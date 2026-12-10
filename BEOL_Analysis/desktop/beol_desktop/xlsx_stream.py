"""Streaming .xlsx reader (standard library only) for sheets too large to hold as a full grid.

A sheet of 85 000 rows × 3 500 columns is 300 million cells: a normal reader expands all of them in memory.
Here the sheet XML is decompressed in chunks and only the cells that are asked for are turned into Python values:
  scan()  → header + an evenly spread sample of rows (for the column picker), memory use independent of the sheet size
  load()  → only the selected columns, as a data.RawSheet
"""
from __future__ import annotations

import datetime as _dt
import html
import re
import zipfile

CHUNK = 8 << 20
_CELL = re.compile(rb'<c\b([^>]*?)(?:/>|>(.*?)</c>)', re.S)
_REF = re.compile(rb'\br="([A-Z]+)(\d+)"')
_T = re.compile(rb'\bt="(\w+)"')
_S = re.compile(rb'\bs="(\d+)"')
_V = re.compile(rb'<v[^>]*>(.*?)</v>', re.S)
_IS = re.compile(rb'<t[^>]*>(.*?)</t>', re.S)
_ROWNUM = re.compile(rb'\br="(\d+)"')
_EPOCH = _dt.datetime(1899, 12, 30)
_BUILTIN_DATE = set(range(14, 23)) | set(range(27, 37)) | {45, 46, 47} | set(range(50, 59))


def col_index(letters: bytes) -> int:
    n = 0
    for ch in letters:
        n = n * 26 + (ch - 64)
    return n - 1


def col_letters(i: int) -> str:
    s, i = "", i + 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


def _trie_regex(words: list[bytes]) -> bytes:
    """compact alternation: one pass over the candidates instead of trying thousands of branches at every cell"""
    trie = {}
    for w in words:
        d = trie
        for ch in w:
            d = d.setdefault(ch, {})
        d[None] = True

    def emit(d):
        end = None in d
        alts = [bytes([ch]) + emit(sub) for ch, sub in sorted((k, v) for k, v in d.items() if k is not None)]
        if not alts:
            return b""
        body = alts[0] if len(alts) == 1 and not end else b"(?:" + b"|".join(alts) + b")"
        return body + (b"?" if end else b"")
    return emit(trie)


def _text(b: bytes) -> str:
    s = b.decode("utf-8", "replace")
    return html.unescape(s) if "&" in s else s


class XlsxStream:
    def __init__(self, path: str, sheet: str | None = None):
        self.path = path
        self.z = zipfile.ZipFile(path)
        wbx = self.z.read("xl/workbook.xml").decode("utf-8", "ignore")
        rels = self.z.read("xl/_rels/workbook.xml.rels").decode("utf-8", "ignore")
        sh = re.findall(r'<sheet\b[^>]*?name="([^"]*)"[^>]*?r:id="([^"]*)"', wbx)
        if not sh:
            raise ValueError("找不到工作表")
        self.sheets = [html.unescape(n) for n, _ in sh]
        self.sheet = sheet if sheet in self.sheets else self.sheets[0]
        rid = sh[self.sheets.index(self.sheet)][1]
        m = re.search(r'<Relationship\b[^>]*?Id="%s"[^>]*?Target="([^"]*)"' % re.escape(rid), rels) or re.search(r'<Relationship\b[^>]*?Target="([^"]*)"[^>]*?Id="%s"' % re.escape(rid), rels)
        if not m:
            raise ValueError("找不到工作表內容")
        t = m.group(1).lstrip("/")
        self.target = t if t.startswith("xl/") else "xl/" + t
        self.date1904 = 'date1904="1"' in wbx or 'date1904="true"' in wbx
        self._shared = None
        self._datefmt = None
        with self.z.open(self.target) as f:
            head = f.read(4096)
        d = re.search(rb'<dimension ref="([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?"', head)
        self.dim = (int(d.group(4)) - int(d.group(2)) + 1, col_index(d.group(3)) - col_index(d.group(1)) + 1) if d and d.group(3) else None

    # ---- workbook parts
    @property
    def shared(self) -> list:
        if self._shared is None:
            out = []
            if "xl/sharedStrings.xml" in self.z.namelist():
                data = self.z.read("xl/sharedStrings.xml")
                for m in re.finditer(rb'<si\b[^>]*?(?:/>|>(.*?)</si>)', data, re.S):
                    body = m.group(1) or b""
                    if b"<rPh" in body:
                        body = re.sub(rb'<rPh\b.*?</rPh>', b"", body, flags=re.S)
                    out.append("".join(_text(t) for t in _IS.findall(body)))
            self._shared = out
        return self._shared

    @property
    def datefmt(self) -> list:
        """per style index: is it a date / time number format?"""
        if self._datefmt is None:
            flags = []
            if "xl/styles.xml" in self.z.namelist():
                st = self.z.read("xl/styles.xml").decode("utf-8", "ignore")
                custom = {}
                for i, code in re.findall(r'<numFmt\b[^>]*?numFmtId="(\d+)"[^>]*?formatCode="([^"]*)"', st):
                    c = re.sub(r'"[^"]*"|\[[^\]]*\]|\\.', "", html.unescape(code))
                    custom[int(i)] = bool(re.search(r"[dmyhs]", c, re.I)) and not re.search(r"[0#?]", c.replace(".0", "").replace(".00", "").replace(".000", "")) or bool(re.search(r"(yy|dd|hh|mm|ss)", c, re.I))
                xfs = re.search(r"<cellXfs\b.*?</cellXfs>", st, re.S)
                for x in re.findall(r'<xf\b([^>]*)', xfs.group(0) if xfs else ""):
                    m = re.search(r'numFmtId="(\d+)"', x)
                    k = int(m.group(1)) if m else 0
                    flags.append(custom.get(k, k in _BUILTIN_DATE))
            self._datefmt = flags
        return self._datefmt

    # ---- cells
    def _value(self, attrs: bytes, inner):
        if inner is None:
            return None
        t = _T.search(attrs)
        t = t.group(1) if t else b"n"
        if t == b"inlineStr":
            return "".join(_text(x) for x in _IS.findall(inner))
        m = _V.search(inner)
        if not m:
            return None
        v = m.group(1)
        if t == b"s":
            i = int(v)
            return self.shared[i] if i < len(self.shared) else None
        if t == b"n":
            try:
                x = float(v)
            except ValueError:
                return None
            s = _S.search(attrs)
            if s:
                k = int(s.group(1))
                df = self.datefmt
                if k < len(df) and df[k]:
                    try:
                        return _EPOCH + _dt.timedelta(days=x + (1462 if self.date1904 else 0), microseconds=0)
                    except OverflowError:
                        return x
            return x
        if t == b"str":
            return _text(v)
        if t == b"b":
            return v == b"1"
        if t == b"d":
            try:
                return _dt.datetime.fromisoformat(v.decode())
            except ValueError:
                return _text(v)
        return None   # t="e": error cell

    def _chunks(self):
        """complete-row chunks of the sheet XML"""
        with self.z.open(self.target) as f:
            tail = b""
            while True:
                buf = f.read(CHUNK)
                if not buf:
                    if tail:
                        yield tail
                    return
                buf = tail + buf
                k = buf.rfind(b"</row>")
                if k < 0:
                    tail = buf
                    continue
                yield buf[: k + 6]
                tail = buf[k + 6:]

    def _row_cells(self, row: bytes, pos_row: int):
        """every cell of one row → {col: value}; cells without r= are positional"""
        out, c = {}, 0
        for m in _CELL.finditer(row):
            attrs = m.group(1)
            r = _REF.search(attrs)
            if r:
                c = col_index(r.group(1))
            v = self._value(attrs, m.group(2))
            if v is not None and v != "":
                out[c] = v
            c += 1
        return out

    def scan(self, n_sample: int = 1200, progress=None):
        """→ (first ≤40 non-empty rows [(sheet row number, {col: value})], evenly spread sample rows [{col: value}], rows seen, cells carry r= refs)"""
        est = self.dim[0] if self.dim else 200_000
        stride = max(1, est // n_sample)
        first, sample, n, has_refs = [], [], 0, True
        total = self.z.getinfo(self.target).file_size or 1
        done = 0
        for chunk in self._chunks():
            done += len(chunk)
            pos = 0
            while True:
                i = chunk.find(b"<row", pos)
                if i < 0:
                    break
                g = chunk.find(b">", i)
                if chunk[g - 1:g] == b"/":      # <row .../> without cells
                    pos = g + 1
                    n += 1
                    continue
                j = chunk.find(b"</row>", g)
                if j < 0:
                    break
                pos = j + 6
                if len(first) < 40 or n % stride == 0:
                    row = chunk[g + 1:j]
                    mr = _ROWNUM.search(chunk[i:g])
                    cells = self._row_cells(row, n)
                    if len(first) < 40:
                        if not first and b"<c" in row and not _REF.search(row[:200]):
                            has_refs = False
                        if cells:
                            first.append((int(mr.group(1)) if mr else n + 1, cells))
                    elif cells:
                        sample.append(cells)
                n += 1
            if progress:
                progress(min(1.0, done / total))
        return first, sample, n, has_refs

    def load(self, cols: list[int], header_rownum: int, progress=None):
        """values of the selected columns for every row after the header → {col: {row: value}}, max row"""
        want = {col_letters(c).encode(): c for c in cols}
        rx = re.compile(rb'<c r="(' + _trie_regex(sorted(want)) + rb')(\d+)"([^>]*?)(?:/>|>(.*?)</c>)', re.S)
        store = {c: {} for c in cols}
        total = self.z.getinfo(self.target).file_size or 1
        done, maxrow, first_data = 0, 0, header_rownum + 1   # 1-based sheet row of the first body row
        val = self._value
        for chunk in self._chunks():
            done += len(chunk)
            for m in rx.finditer(chunk):
                r = int(m.group(2))
                if r < first_data:
                    continue
                v = val(m.group(3), m.group(4))
                if v is None or v == "":
                    continue
                store[want[m.group(1)]][r] = v
                if r > maxrow:
                    maxrow = r
            if progress:
                progress(min(1.0, done / total))
        return store, maxrow
