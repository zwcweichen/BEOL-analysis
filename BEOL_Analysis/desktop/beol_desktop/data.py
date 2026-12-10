"""Reading a sheet / text table with native cell values, plus exact column statistics.

Light-weight on purpose (numpy + python-calamine only, no dataframe library): the packaged exe stays small.
Excel cells keep their own type (float / str / datetime / bool) exactly as the JS tool sees them; text files are all strings.
The browser decides column types and roles from the first rows (same JS importer as the HTML tool); `build.py` applies them to the full table.
"""
from __future__ import annotations

import calendar
import csv
import datetime as _dt
import math
import os
import re

EXCEL_EXT = {".xlsx", ".xlsm", ".xls", ".xlsb", ".ods"}
TEXT_EXT = {".csv", ".tsv", ".txt"}
HEAD_ROWS = 3000
NUM_RE = re.compile(r"^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$")


class RawSheet:
    """cols: one tuple per column (body rows only, header removed); headers: raw header cell per column"""
    def __init__(self, path, sheet, sheets, cols, headers, n):
        self.path, self.sheet, self.sheets, self.cols, self.headers, self.nrows = path, sheet, sheets, cols, headers, n

    @property
    def ncols(self):
        return len(self.cols)


def blank(v) -> bool:
    return v is None or v == "" or (type(v) is str and not v.strip()) or (type(v) is float and v != v)


def _detect_header(rows) -> int:
    """port of importer.js detectHeaderRow"""
    lim = min(len(rows), 30)
    maxw = max([sum(1 for v in rows[i] if not blank(v)) for i in range(lim)] or [0])
    for i in range(lim):
        row = [v for v in rows[i] if not blank(v)]
        if len(row) < max(2, maxw * 0.6):
            continue
        txt = sum(1 for v in row if type(v) is str and not NUM_RE.match(v.strip().replace(",", "")))
        if txt / len(row) >= 0.8:
            return i
    return 0


# ---------------------------------------------------------------- text files
def _sniff_text(path: str):
    with open(path, "rb") as f:
        head = f.read(1 << 16)
    enc = "utf-8-sig"
    for cand in ("utf-8-sig", "cp950", "gb18030"):
        try:
            import codecs
            codecs.getincrementaldecoder(cand)().decode(head, final=False)
            enc = cand
            break
        except UnicodeDecodeError:
            continue
    lines = head.decode(enc, errors="ignore").splitlines()[:1]
    line = lines[0] if lines else ""
    cand = {"\t": line.count("\t"), ",": line.count(","), ";": line.count(";"), "|": line.count("|")}
    sep = max(cand, key=cand.get)
    if cand[sep] == 0:
        sep = "\t" if os.path.splitext(path)[1].lower() in (".tsv", ".txt") else ","
    return enc, sep


def _read_text(path: str):
    enc, sep = _sniff_text(path)
    csv.field_size_limit(1 << 30)
    with open(path, "r", encoding=enc, errors="replace", newline="") as f:
        rows = [r for r in csv.reader(f, delimiter=sep) if r]
    w = max((len(r) for r in rows[:1000]), default=0)
    w = max(w, max((len(r) for r in rows), default=0))
    for r in rows:
        if len(r) < w:
            r.extend([""] * (w - len(r)))
    return rows


def sheet_names(path: str):
    if os.path.splitext(path)[1].lower() in EXCEL_EXT:
        from python_calamine import CalamineWorkbook
        return list(CalamineWorkbook.from_path(path).sheet_names)
    return ["Sheet1"]


MAX_CELLS = 60_000_000   # rows × columns the in-memory reader can take on an ordinary PC (≈ 4–5 GB)


def sheet_dimension(path: str, sheet: str | None):
    """(rows, cols) declared by an .xlsx sheet, read from the first bytes of its XML — None when unknown. Costs nothing, so it runs before the real read."""
    import zipfile
    try:
        with zipfile.ZipFile(path) as z:
            wbx = z.read("xl/workbook.xml").decode("utf-8", "ignore")
            rels = z.read("xl/_rels/workbook.xml.rels").decode("utf-8", "ignore")
            sheets = re.findall(r'<sheet\b[^>]*?name="([^"]*)"[^>]*?r:id="([^"]*)"', wbx)
            if not sheets:
                return None
            rid = next((r for nm, r in sheets if nm == sheet), sheets[0][1])
            m = re.search(r'<Relationship\b[^>]*?Id="%s"[^>]*?Target="([^"]*)"' % re.escape(rid), rels) or re.search(r'<Relationship\b[^>]*?Target="([^"]*)"[^>]*?Id="%s"' % re.escape(rid), rels)
            if not m:
                return None
            target = m.group(1).lstrip("/")
            target = target if target.startswith("xl/") else "xl/" + target
            with z.open(target) as f:
                head = f.read(4096).decode("utf-8", "ignore")
        d = re.search(r'<dimension ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"', head)
        if not d:
            return None
        colnum = lambda t: sum((ord(ch) - 64) * 26 ** i for i, ch in enumerate(reversed(t)))
        return int(d.group(4)) - int(d.group(2)) + 1, colnum(d.group(3)) - colnum(d.group(1)) + 1
    except Exception:
        return None


class TooLarge(ValueError):
    pass


def load_raw(path: str, sheet: str | None = None) -> RawSheet:
    ext = os.path.splitext(path)[1].lower()
    if ext in (".xlsx", ".xlsm"):
        dim = sheet_dimension(path, sheet)
        if dim and dim[0] * dim[1] > MAX_CELLS:
            raise TooLarge(f"這張工作表有 {dim[0]:,} 列 × {dim[1]:,} 欄（{dim[0] * dim[1] / 1e6:.0f} 百萬格），超過目前一次可載入的 {MAX_CELLS // 1_000_000} 百萬格。"
                           f"請先只匯出需要的欄位（量測項目與要比較的機台欄），或分成多個檔案。")
    if ext in EXCEL_EXT:
        from python_calamine import CalamineWorkbook
        wb = CalamineWorkbook.from_path(path)
        names = list(wb.sheet_names)
        sh = sheet if sheet in names else names[0]
        rows = wb.get_sheet_by_name(sh).to_python()
        del wb
    elif ext in TEXT_EXT or ext == "":
        names, sh = ["Sheet1"], "Sheet1"
        rows = _read_text(path)
    else:
        raise ValueError(f"不支援的檔案格式：{ext}（支援 xlsx、xlsm、xls、xlsb、csv、tsv、txt）")
    if not rows:
        return RawSheet(path, sh, names, [], [], 0)
    k = _detect_header(rows[:30])
    headers = list(rows[k])
    del rows[: k + 1]
    rows = [r for r in rows if any(not blank(c) for c in r)]
    n = len(rows)
    cols = list(zip(*rows)) if rows else [() for _ in headers]
    del rows
    return RawSheet(path, sh, names, cols, headers, n)


def _json_cell(v):
    t = type(v)
    if t is str or t is int:
        return v
    if t is float:
        return v if math.isfinite(v) else None
    if v is None:
        return None
    if t is bool:
        return 1 if v else 0
    if isinstance(v, _dt.datetime):
        return v.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(v, _dt.date):
        return v.strftime("%Y-%m-%d 00:00:00")
    return str(v)


def head_aoa(raw: RawSheet, n: int = HEAD_ROWS):
    """header + a sample for the browser's type / role guess (dates travel as 'YYYY-MM-DD HH:MM:SS').

    Each column carries ITS OWN first non-blank values taken from the whole table (rows are therefore not aligned):
    a measurement that is empty for the first thousands of wafers is still recognised as a number, exactly as the
    HTML tool does when it holds every row. Very wide tables get a shorter sample per column."""
    n = max(60, min(n, 1_500_000 // max(1, raw.ncols)))
    hdr = [None if blank(h) else (h if type(h) is str else _json_cell(h)) for h in raw.headers]
    hdr = [h if h is None or type(h) is str else str(h) for h in hdr]
    samples = []
    for c in raw.cols:
        out = []
        for v in c:
            if v is None or v == "" or (type(v) is str and not v.strip()) or (type(v) is float and v != v):
                continue
            out.append(_json_cell(v))
            if len(out) >= n:
                break
        samples.append(out)
    depth = max((len(x) for x in samples), default=0)
    return [hdr] + [[x[i] if i < len(x) else None for x in samples] for i in range(depth)]


def column_stats(raw: RawSheet) -> dict:
    """exact counts over the whole table: n non-blank, n unique among the first 20 000 non-blank (as the JS importer does)"""
    stats = {}
    for i, c in enumerate(raw.cols):
        nb, seen = 0, set()
        for v in c:
            if v is None or v == "" or (type(v) is str and not v.strip()) or (type(v) is float and v != v):
                continue
            nb += 1
            if nb <= 20000:
                seen.add(v.strip() if type(v) is str else v)
        stats[i] = {"nonBlank": nb, "unique": len(seen)}
    return {"nRows": raw.nrows, "stats": stats}


def ms_of(v: _dt.datetime) -> float:
    return calendar.timegm(v.timetuple()) * 1000.0 + v.microsecond // 1000


# ---------------------------------------------------------------- very large sheets: scan → pick columns → load only those
PICK_CELLS = 15_000_000   # above this (and more than PICK_COLS columns) an .xlsx sheet is scanned first and the user picks the columns to load
PICK_COLS = 200
_ID_RX = re.compile(r"wafer|^wf|片號|lot|批號", re.I)
_COND_RX = re.compile(r"fab|bsl|cip|split|cond|route|recipe|part|product|device|tech|type", re.I)
_GROUP_RX = re.compile(r"^\s*[\[【(（]([^\]】)）]{1,40})[\]】)）]")


def needs_pick(path: str, sheet: str | None):
    if os.path.splitext(path)[1].lower() not in (".xlsx", ".xlsm"):
        return False
    dim = sheet_dimension(path, sheet)
    return bool(dim and dim[0] * dim[1] > PICK_CELLS and dim[1] > PICK_COLS)   # long-but-narrow tables are read whole


def _locate_header(first):
    """first = [(sheet row number, {col: value})] → (index in `first`, sheet row number, width)"""
    width = max((max(c) + 1 for _, c in first if c), default=0)
    rows = [[c.get(i) for i in range(width)] for _, c in first]
    k = _detect_header(rows)
    return k, first[k][0], width


def scan_columns(path: str, sheet: str | None, progress=None) -> dict:
    """column list of a very large sheet with a type guess from an evenly spread sample (memory does not grow with the sheet)"""
    from .xlsx_stream import XlsxStream
    x = XlsxStream(path, sheet)
    first, sample, n_rows, has_refs = x.scan(progress=progress)
    if not first:
        raise ValueError("工作表沒有資料")
    k, hrow, width = _locate_header(first)
    hdr = first[k][1]
    rows = [c for _, c in first[k + 1:]] + sample
    width = max([width] + [max(c) + 1 for c in rows if c])
    cols, seen = [], {}
    for i in range(width):
        vals = [r[i] for r in rows if i in r and not blank(r[i])]
        name = hdr.get(i)
        if name is None and not vals:
            continue
        name = f"Column {i + 1}" if blank(name) else str(name).strip()
        if name in seen:
            seen[name] += 1
            name = f"{name}_{seen[name]}"
        else:
            seen[name] = 1
        nnum = sum(1 for v in vals if type(v) is float or type(v) is int or (type(v) is str and NUM_RE.match(v.strip().replace(",", ""))))
        ndt = sum(1 for v in vals if isinstance(v, _dt.date))
        kind = "empty" if not vals else "datetime" if ndt / len(vals) >= 0.9 else "number" if nnum / len(vals) >= 0.95 else "text"
        g = _GROUP_RX.match(name)
        cols.append({"idx": i, "name": name, "kind": kind, "fill": round(len(vals) / max(1, len(rows)), 3), "uniq": len(set(map(str, vals))),
                     "sample": [_json_cell(v) for v in vals[:3]], "group": g.group(1).strip() if g else ""})
    # default selection: what an analysis needs — ids, numbers (items), a few dates, and text columns that look like a condition
    n_dt = sum(1 for c in cols if c["kind"] == "datetime")
    cond = [c for c in cols if c["kind"] == "text" and _COND_RX.search(c["name"]) and 2 <= c["uniq"] <= 12 and c["fill"] >= 0.3]
    first_text = next((c for c in cols if c["kind"] == "text"), None)
    for c in cols:
        c["pre"] = (c["kind"] == "number" or (c["kind"] == "datetime" and (n_dt <= 10 or re.search(r"wat|meas|量測", c["name"], re.I)))
                    or (c["kind"] == "text" and (bool(_ID_RX.search(c["name"])) and not c["group"] or c is first_text))
                    or (c in cond and len(cond) <= 30))
    return {"sheet": x.sheet, "sheets": x.sheets, "nRows": max(0, n_rows - (k + 1)), "nCols": len(cols), "sampleRows": len(rows), "headerRow": hrow,
            "hasRefs": has_refs, "columns": cols, "condHint": len(cond) > 30}


def load_selected(path: str, sheet: str | None, cols: list[int], header_rownum: int, progress=None) -> RawSheet:
    """only the chosen columns of a very large sheet"""
    from .xlsx_stream import XlsxStream
    x = XlsxStream(path, sheet)
    cols = sorted(set(int(c) for c in cols))
    if not cols:
        raise ValueError("沒有選擇任何欄位")
    store, maxrow = x.load(cols, header_rownum - 1, progress=progress)   # header itself: rows ≥ header
    headers = [store[c].pop(header_rownum, None) for c in cols]
    rows = sorted(set().union(*[s.keys() for s in store.values()]))
    if len(rows) * len(cols) > MAX_CELLS:
        raise TooLarge(f"選了 {len(cols):,} 欄 × {len(rows):,} 列（{len(rows) * len(cols) / 1e6:.0f} 百萬格），超過一次可載入的 {MAX_CELLS // 1_000_000} 百萬格，請減少欄位。")
    out = []
    for c in cols:
        g = store[c].get
        out.append(tuple(g(r) for r in rows))
        store[c] = None
    return RawSheet(path, x.sheet, x.sheets, out, headers, len(rows))
