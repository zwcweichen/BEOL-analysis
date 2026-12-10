"""Reading a sheet / text table with native cell types, plus exact column statistics.

Excel: numbers stay float64 and dates stay datetimes (reading everything as text would lose precision on small values
such as leakage currents). Text files: every column is text; numbers / dates are parsed later with the same rules as the JS tool.
The browser decides column types and roles from the first rows (same JS importer as the HTML tool); `build.py` applies them to the full table.
"""
from __future__ import annotations

import codecs
import os
import re
import polars as pl

EXCEL_EXT = {".xlsx", ".xlsm", ".xls", ".xlsb"}
TEXT_EXT = {".csv", ".tsv", ".txt"}
HEAD_ROWS = 3000
NUM_RE = r"^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$"
_NUM = re.compile(NUM_RE)


class RawSheet:
    """df: body rows only (header removed), columns named c0..cN with native dtypes; headers: raw header text per column (None = blank)"""
    def __init__(self, path, sheet, sheets, df: pl.DataFrame, headers: list):
        self.path, self.sheet, self.sheets, self.df, self.headers = path, sheet, sheets, df, headers

    @property
    def nrows(self):
        return self.df.height

    @property
    def ncols(self):
        return self.df.width


def is_text(dt) -> bool:
    return dt in (pl.Utf8, pl.String)


def nonblank(df: pl.DataFrame, c: str) -> pl.Expr:
    if is_text(df.schema[c]):
        return (pl.col(c).str.strip_chars().str.len_chars() > 0).fill_null(False)
    if df.schema[c] in (pl.Float64, pl.Float32):
        return pl.col(c).is_not_null() & pl.col(c).is_not_nan()
    return pl.col(c).is_not_null()


def _detect_header(rows: list[list]) -> int:
    """port of importer.js detectHeaderRow on text rows"""
    blank = lambda v: v is None or (isinstance(v, str) and not v.strip())
    lim = min(len(rows), 30)
    maxw = max([sum(1 for v in rows[i] if not blank(v)) for i in range(lim)] or [0])
    for i in range(lim):
        row = [v for v in rows[i] if not blank(v)]
        if len(row) < max(2, maxw * 0.6):
            continue
        txt = sum(1 for v in row if isinstance(v, str) and not _NUM.match(v.strip().replace(",", "")))
        if txt / len(row) >= 0.8:
            return i
    return 0


# ---------------------------------------------------------------- text files
def _sniff_text(path: str):
    with open(path, "rb") as f:
        head = f.read(1 << 16)
    enc = "utf-8"
    try:
        codecs.getincrementaldecoder("utf-8-sig")().decode(head, final=False)
    except UnicodeDecodeError:
        enc = "cp950"
        try:
            codecs.getincrementaldecoder("cp950")().decode(head, final=False)
        except UnicodeDecodeError:
            enc = "gb18030"
    lines = head.decode("utf-8-sig" if enc == "utf-8" else enc, errors="ignore").splitlines()[:1]
    line = lines[0] if lines else ""
    cand = {"\t": line.count("\t"), ",": line.count(","), ";": line.count(";"), "|": line.count("|")}
    sep = max(cand, key=cand.get)
    if cand[sep] == 0:
        sep = "\t" if os.path.splitext(path)[1].lower() in (".tsv", ".txt") else ","
    return enc, sep


def _read_text(path: str) -> pl.DataFrame:
    enc, sep = _sniff_text(path)
    kw = dict(has_header=False, separator=sep, infer_schema=False, truncate_ragged_lines=True, quote_char='"')
    if enc == "utf-8":
        return pl.read_csv(path, encoding="utf8-lossy", **kw)
    with open(path, "rb") as f:
        text = f.read().decode(enc, errors="replace")
    return pl.read_csv(text.encode("utf-8"), **kw)


# ---------------------------------------------------------------- excel
def _undo_dedup(names: list[str]) -> list:
    """fastexcel renames blank headers to __UNNAMED__n and duplicates to name_1, name_2…; give the JS importer the raw header text back"""
    out, seen = [], {}
    for n in names:
        if n.startswith("__UNNAMED__"):
            out.append(None)
            continue
        m = re.match(r"^(.*)_(\d+)$", n)
        if m and seen.get(m.group(1)) == int(m.group(2)):
            n = m.group(1)
        seen[n] = seen.get(n, 0) + 1
        out.append(n)
    return out


def _load_excel(path: str, sheet: str | None):
    import fastexcel
    wb = fastexcel.read_excel(path)
    names = list(wb.sheet_names)
    sh = sheet if sheet in names else names[0]
    load = lambda **kw: wb.load_sheet_by_name(sh, schema_sample_rows=100000, **kw).to_polars()
    df = load(header_row=0)
    # header not on the first row (title lines above the table)? re-detect on the first rows and reload from there
    prev = [[None if n.startswith("__UNNAMED__") else n for n in df.columns]] + [[None if v is None else (v if isinstance(v, str) else str(v)) for v in r] for r in df.head(29).iter_rows()]
    k = _detect_header(prev)
    if k > 0:
        df = load(header_row=k)
    headers = _undo_dedup(df.columns)
    # text-typed columns that are in fact numeric (numbers stored as text, or mixed with a few words): re-read as float so no digits are lost
    fix = []
    for c in df.columns:
        if not is_text(df.schema[c]):
            continue
        s = df[c].drop_nulls().head(HEAD_ROWS).str.strip_chars()
        s = s.filter(s.str.len_chars() > 0)
        if s.len() and s.str.replace_all(",", "").str.contains(NUM_RE).sum() / s.len() >= 0.95:
            fix.append(c)
    if fix:
        try:
            f2 = wb.load_sheet_by_name(sh, header_row=k, use_columns=fix, dtypes={c: "float" for c in fix}).to_polars()
            parsed = df.select([pl.col(c).str.strip_chars().str.replace_all(",", "").cast(pl.Float64, strict=False).alias(c) for c in fix])
            df = df.with_columns([pl.coalesce([f2[c], parsed[c]]).alias(c) for c in fix if c in f2.columns and f2.height == df.height])
        except Exception:
            pass
    return names, sh, df, headers


def load_raw(path: str, sheet: str | None = None) -> RawSheet:
    ext = os.path.splitext(path)[1].lower()
    if ext in EXCEL_EXT:
        names, sh, df, headers = _load_excel(path, sheet)
    elif ext in TEXT_EXT or ext == "":
        names, sh = ["Sheet1"], "Sheet1"
        t = _read_text(path)
        k = _detect_header([list(r) for r in t.head(30).iter_rows()])
        headers = [None if v is None or not str(v).strip() else str(v).strip() for v in t.row(k)] if t.height else []
        df = t.slice(k + 1)
    else:
        raise ValueError(f"不支援的檔案格式：{ext}（支援 xlsx、xlsm、xls、xlsb、csv、tsv、txt）")
    df.columns = [f"c{i}" for i in range(df.width)]
    return RawSheet(path, sh, names, df, headers)


def head_aoa(raw: RawSheet, n: int = HEAD_ROWS) -> list[list]:
    """header + first rows as arrays — the browser runs its own type / role guess on these (dates travel as 'YYYY-MM-DD HH:MM:SS')"""
    h = raw.df.head(n)
    ex = []
    for c in h.columns:
        dt = h.schema[c]
        if dt.is_temporal():
            ex.append(pl.col(c).cast(pl.Datetime("ms")).dt.strftime("%Y-%m-%d %H:%M:%S").alias(c))
        elif dt in (pl.Float64, pl.Float32):
            ex.append(pl.when(pl.col(c).is_finite()).then(pl.col(c)).otherwise(None).alias(c))
        elif dt == pl.Boolean:
            ex.append(pl.col(c).cast(pl.Float64).alias(c))
        else:
            ex.append(pl.col(c))
    return [list(raw.headers)] + [list(r) for r in h.select(ex).iter_rows()]


def body(raw: RawSheet) -> pl.DataFrame:
    """rows with at least one non-blank cell"""
    df = raw.df
    keep = None
    for c in df.columns:
        m = nonblank(df, c)
        keep = m if keep is None else (keep | m)
    return df.filter(keep) if keep is not None else df


def column_stats(raw: RawSheet) -> dict:
    """exact counts over the whole table: n non-blank, n unique among the first 20 000 non-blank (as the JS importer does)"""
    b = body(raw)
    stats = {}
    for i, c in enumerate(b.columns):
        s = b.filter(nonblank(b, c))[c]
        if is_text(s.dtype):
            s = s.str.strip_chars()
        stats[i] = {"nonBlank": int(s.len()), "unique": int(s.head(20000).n_unique()) if s.len() else 0}
    return {"nRows": b.height, "stats": stats}
