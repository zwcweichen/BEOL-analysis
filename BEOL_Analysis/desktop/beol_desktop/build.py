"""Apply the column definitions decided in the browser (same JS importer as the HTML tool) to the full table.

Port of src/js/transform.js (fromWide / fromLong) and engine.js E.toWafer / E.wiwMap — wafer-level result only:
the site-level rows stay in Python, the browser receives the wafer table plus within-wafer σ per item.
"""
from __future__ import annotations

import math
import re
import polars as pl
from .data import RawSheet, body as _rawbody, is_text

NUM_RE = r"^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$"
NAME_SKIP = re.compile(r"^(site|x|y|r \(mm\)|slot|wafer|lot)$", re.I)
NONE = pl.lit(None, dtype=pl.Utf8)
SITE_ROWS_MAX = 150_000   # above this a by-site wide table is averaged per wafer in Python (σ within wafer is kept)


# ---------------------------------------------------------------- typing (mirror of App.toNumber / App.toDate / String(v))
def _txt(c: str, dt) -> pl.Expr:
    if is_text(dt):
        s = pl.col(c).str.strip_chars()
        return pl.when(s.str.len_chars() > 0).then(s).otherwise(None)
    if dt.is_temporal():
        return pl.col(c).cast(pl.Datetime("ms")).dt.strftime("%Y/%m/%d %H:%M:%S")
    if dt in (pl.Float64, pl.Float32):   # 12.0 → "12" as JS String(12)
        v = pl.col(c)
        return pl.when(v.is_finite() & (v == v.round(0)) & (v.abs() < 1e15)).then(v.cast(pl.Int64, strict=False).cast(pl.Utf8)).otherwise(v.cast(pl.Utf8))
    return pl.col(c).cast(pl.Utf8)


def _num(c: str, dt) -> pl.Expr:
    if is_text(dt):
        s = pl.col(c).str.strip_chars().str.replace_all(",", "")
        return pl.when(s.str.contains(NUM_RE)).then(s).otherwise(None).cast(pl.Float64, strict=False)
    if dt.is_temporal():
        return pl.col(c).cast(pl.Datetime("ms")).dt.timestamp("ms").cast(pl.Float64)
    v = pl.col(c).cast(pl.Float64, strict=False)
    return pl.when(v.is_finite()).then(v).otherwise(None)


_DT_PATS = [
    (r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?", (1, 2, 3, 4, 5, 6)),
    (r"^(\d{4})(\d{2})(\d{2})(?:[ T]?(\d{2}):?(\d{2})(?::?(\d{2}))?)?$", (1, 2, 3, 4, 5, 6)),
    (r"^(\d{4})年(\d{1,2})月(\d{1,2})日?(?:\s*(\d{1,2}):(\d{2}))?", (1, 2, 3, 4, 5, None)),
]


def _dt(c: str, dt) -> pl.Expr:
    if dt.is_temporal():
        return pl.col(c).cast(pl.Datetime("ms"))
    if not is_text(dt):   # Excel serial date
        v = pl.col(c).cast(pl.Float64, strict=False)
        return pl.when((v > 20000) & (v < 80000)).then(((v - 25569) * 86400000).round(0).cast(pl.Int64, strict=False).cast(pl.Datetime("ms"))).otherwise(None)
    s = pl.col(c).str.strip_chars()
    parts = []
    for pat, idx in _DT_PATS:
        g = [s.str.extract(pat, i) if i else NONE for i in idx]
        f = lambda e, w: e.cast(pl.Int32, strict=False).fill_null(0).cast(pl.Utf8).str.zfill(w)
        iso = pl.format("{}-{}-{} {}:{}:{}", f(g[0], 4), f(g[1], 2), f(g[2], 2), f(g[3], 2), f(g[4], 2), f(g[5], 2))
        parts.append(pl.when(s.str.contains(pat)).then(iso.str.to_datetime("%Y-%m-%d %H:%M:%S", strict=False)).otherwise(None))
    # fractional seconds ("…:13.178008921"), truncated to ms as a JS Date would hold them
    ms = s.str.extract(r"^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}[ T]\d{1,2}:\d{2}:\d{2}[.,](\d{1,3})", 1).str.pad_end(3, "0").cast(pl.Int64, strict=False).fill_null(0)
    return pl.coalesce(parts).cast(pl.Datetime("ms")) + pl.duration(milliseconds=ms)


def _typed(raw: pl.DataFrame, cols: list[dict]) -> pl.DataFrame:
    ex = []
    for c in cols:
        n = f"c{c['idx']}"
        dt = raw.schema[n]
        e = _num(n, dt) if c["type"] == "number" else _dt(n, dt) if c["type"] == "datetime" else _txt(n, dt)
        ex.append(e.alias(f"t{c['idx']}"))
    return raw.select(ex)


# ---------------------------------------------------------------- output encoding
def _enc_series(s: pl.Series, typ: str):
    if typ == "datetime":
        return s.dt.timestamp("ms").to_list()
    if s.dtype in (pl.Float64, pl.Float32):
        s = pl.select(pl.when(s.is_finite()).then(s).otherwise(None)).to_series()
    return s.to_list()


def _payload(name: str, kind: str, df: pl.DataFrame, cols: list[dict]) -> dict:
    data = {c["name"]: _enc_series(df[c["name"]], c["type"]) for c in cols}
    return {"name": name, "kind": kind, "columns": cols, "n": df.height, "data": data}


def _pick_wafer(cols: list[dict]):
    w = next((c for c in cols if c["role"] == "wafer"), None) or next((c for c in cols if c["type"] == "text" and re.search("wafer", c["name"], re.I)), None) or next((c for c in cols if c["type"] == "text"), None)
    return w["name"] if w else None


def _wiw(df: pl.DataFrame, wafer: str, items: list[str]) -> dict:
    """within-wafer σ per item: dict item -> list aligned with the wafer rows of `df` (None if < 3 values)"""
    return {}


# ---------------------------------------------------------------- wide
def build_wide(raw: RawSheet, d: dict) -> dict:
    cols = [c for c in d["columns"] if c["role"] != "ignore"]
    inv_abs = float(d.get("invalidAbs", 1e30))
    t = _typed(_rawbody(raw), cols)
    t.columns = [c["name"] for c in cols]
    n_site = t.height
    invalid = 0
    for c in cols:
        if c["role"] == "measure" and c["type"] == "number":
            bad = t[c["name"]].abs() >= inv_abs
            k = int(bad.sum() or 0)
            if k:
                invalid += k
                t = t.with_columns(pl.when(bad).then(None).otherwise(pl.col(c["name"])).alias(c["name"]))
    dscols = [{"name": c["name"], "type": c["type"], "role": c["role"]} for c in cols]
    wafer = d.get("waferHint") or _pick_wafer(dscols)
    out_df, collapsed, wiw = t, False, {}
    if wafer and wafer in t.columns:
        nuniq = t[wafer].drop_nulls().n_unique()
        if nuniq and t.height / nuniq > 1.5 and t.height > SITE_ROWS_MAX:   # small by-site tables go to the page unchanged (by-site grain stays available)
            collapsed = True
            numc = [c["name"] for c in dscols if c["type"] == "number"]
            oth = [c["name"] for c in dscols if c["type"] != "number" and c["name"] != wafer]
            ag = [pl.col(c).mean().alias(c) for c in numc if c != wafer]
            ag += [pl.col(c).first().alias(c) for c in oth]
            sd = [pl.when(pl.col(c).count() >= 3).then(pl.col(c).std()).otherwise(None).alias(f"__sd__{c}") for c in numc if c != wafer]
            g = t.filter(pl.col(wafer).is_not_null()).group_by(wafer, maintain_order=True).agg(ag + sd)
            wiw = {c: _enc_series(g[f"__sd__{c}"], "number") for c in numc if c != wafer and g[f"__sd__{c}"].null_count() < g.height}
            out_df = g.select([c["name"] for c in dscols])
    info = {"invalid": invalid, "nSite": n_site, "nRowsRaw": n_site, "collapsed": collapsed, "waferCol": wafer}
    return {"format": "wide", "ds": _payload(d.get("name", "data"), "wafer", out_df, dscols), "wiw": wiw, "wiwKey": wafer, "specs": {}, "info": info}


# ---------------------------------------------------------------- long
def build_long(raw: RawSheet, d: dict) -> dict:
    C = d["columns"]
    cols = [c for c in C if c["role"] != "ignore"]
    inv_abs = float(d.get("invalidAbs", 1e30))
    t = _typed(_rawbody(raw), C)   # all columns, typed as t{idx}
    t = t.with_row_index("_r")

    def find(role, block):
        for c in C:
            if c["role"] == role and (c.get("block") or "") == block:
                return c
        return None

    wafer = next((c for c in C if c["role"] == "wafer"), None)
    if wafer is None:
        raise ValueError("長表需要指定 Wafer ID 欄位")
    shared = {k: find(k, "") for k in ("lot", "time", "station")}
    cond = [c for c in C if c["role"] == "condition"]
    blocks = []
    for b in d.get("blocks", []):
        bb = {"name": b["name"], "agg": b.get("agg") or "mean"}
        for r in ("item", "value", "site", "x", "y", "lsl", "target", "usl", "unit", "time", "station", "lot"):
            bb[r] = find(r, b["name"])
        if bb["item"] and bb["value"]:
            blocks.append(bb)
    if not blocks:
        raise ValueError("找不到完整的 Item name + Value 組合，請檢查 Block 設定")

    ref = lambda c: pl.col(f"t{c['idx']}") if c else None
    def pick(*cs, as_type=None):
        es = [ref(c) for c in cs if c]
        return pl.coalesce(es) if es else pl.lit(None)

    pieces = []
    for bi, b in enumerate(blocks):
        item = ref(b["item"])
        if b["item"]["type"] == "number":
            item = item.cast(pl.Utf8)
        site = ref(b["site"])
        if b["site"] and b["site"]["type"] == "number":
            site = site.cast(pl.Utf8)
        elif b["site"] and b["site"]["type"] == "datetime":
            site = site.cast(pl.Utf8)
        ex = [
            pl.col("_r"), pl.lit(bi).alias("_b"),
            ref(wafer).alias("Wafer ID"),
            pick(b["lot"], shared["lot"]).alias("Lot ID"),
            pl.lit(b["name"]).alias("Block"),
            pl.coalesce([x for x in (ref(b["station"]), ref(shared["station"])) if x is not None] + [pl.lit(b["name"])]).alias("Station"),
            pick(b["time"], shared["time"]).alias("Time"),
            item.alias("Item"),
            (site if site is not None else pl.lit(None, dtype=pl.Utf8)).alias("Site"),
            ref(b["value"]).alias("Raw Value"),
            (ref(b["x"]) if b["x"] else pl.lit(None, dtype=pl.Float64)).alias("X"),
            (ref(b["y"]) if b["y"] else pl.lit(None, dtype=pl.Float64)).alias("Y"),
        ]
        for c in cond:
            ex.append(pl.col(f"t{c['idx']}").alias(f"cond::{c['name']}"))
        for r in ("lsl", "target", "usl"):
            ex.append((ref(b[r]) if b[r] else pl.lit(None, dtype=pl.Float64)).alias(f"spec::{r}"))
        ex.append((ref(b["unit"]).cast(pl.Utf8) if b["unit"] else pl.lit(None, dtype=pl.Utf8)).alias("spec::unit"))
        pieces.append(t.select(ex).filter(pl.col("Wafer ID").is_not_null() & pl.col("Item").is_not_null()))
    tidy = pl.concat(pieces, how="vertical_relaxed").sort(["_r", "_b"], maintain_order=True)

    # item name collisions across blocks → "block:item"
    mult = tidy.select(["Item", "Block"]).unique().group_by("Item").agg(pl.col("Block").n_unique().alias("nb")).filter(pl.col("nb") > 1)["Item"].to_list()
    if mult:
        tidy = tidy.with_columns(pl.when(pl.col("Item").is_in(mult)).then(pl.col("Block") + ":" + pl.col("Item")).otherwise(pl.col("Item")).alias("Item"))
    bad = pl.col("Raw Value").abs() >= inv_abs
    tidy = tidy.with_columns(bad.fill_null(False).cast(pl.Int32).alias("Invalid"),
                             pl.when(bad).then(None).otherwise(pl.col("Raw Value")).alias("Value"))
    invalid = int(tidy["Invalid"].sum())

    # specs: first non-null per item
    specs = {}
    sp = tidy.group_by("Item", maintain_order=True).agg([pl.col(f"spec::{k}").drop_nulls().first() for k in ("lsl", "target", "usl", "unit")])
    for r in sp.iter_rows(named=True):
        specs[r["Item"]] = {"unit": r["spec::unit"] or "", "lsl": r["spec::lsl"], "target": r["spec::target"], "usl": r["spec::usl"]}

    # items (first appearance) and their block agg
    items_df = tidy.group_by("Item", maintain_order=True).agg(pl.col("Block").first())
    items = items_df["Item"].to_list()
    agg_of = {b["name"]: b["agg"] for b in blocks}
    item_agg = {r["Item"]: agg_of[r["Block"]] for r in items_df.iter_rows(named=True)}
    has_inv = set(tidy.filter(pl.col("Invalid") == 1)["Item"].unique().to_list())

    waf = tidy.select("Wafer ID").unique(maintain_order=True)
    # lot (earliest / latest by time)
    lots = (tidy.filter(pl.col("Lot ID").is_not_null())
            .with_columns(pl.col("Time").dt.timestamp("ms").fill_null(0).alias("_t"))
            .sort("_t", maintain_order=True))
    lot_g = lots.group_by("Wafer ID", maintain_order=True).agg(
        pl.col("Lot ID").first().alias("Lot ID"), pl.col("Lot ID").last().alias("Lot ID (最終)"), pl.col("Lot ID").n_unique().alias("_nl"))
    lot_changes = bool((lot_g["_nl"] > 1).any()) if lot_g.height else False
    wide = waf.join(lot_g.select(["Wafer ID", "Lot ID"] + (["Lot ID (最終)"] if lot_changes else [])), on="Wafer ID", how="left")
    wcols = [{"name": "Wafer ID", "type": "text", "role": "wafer"}, {"name": "Lot ID", "type": "text", "role": "lot"}]
    if lot_changes:
        wcols.append({"name": "Lot ID (最終)", "type": "text", "role": "lot"})
    # condition columns: first non-null
    if cond:
        cg = tidy.group_by("Wafer ID", maintain_order=True).agg([pl.col(f"cond::{c['name']}").drop_nulls().first().alias(c["name"]) for c in cond])
        wide = wide.join(cg, on="Wafer ID", how="left")
        wcols += [{"name": c["name"], "type": c["type"], "role": "condition"} for c in cond]
    # station times
    st_order = []
    tt = tidy.filter(pl.col("Time").is_not_null())
    if tt.height:
        st_order = tt.select(pl.col("Station").cast(pl.Utf8)).unique(maintain_order=True)["Station"].to_list()
        sg = tt.group_by(["Wafer ID", "Station"]).agg(pl.col("Time").min().alias("t")).pivot(on="Station", index="Wafer ID", values="t")
        sg = sg.rename({s: f"{s} 時間" for s in sg.columns if s != "Wafer ID"})
        wide = wide.join(sg, on="Wafer ID", how="left")
        for s in st_order:
            n = f"{s} 時間"
            if n not in wide.columns:
                wide = wide.with_columns(pl.lit(None, dtype=pl.Datetime("ms")).alias(n))
            wcols.append({"name": n, "type": "datetime", "role": "time"})
    # items (mean / median per wafer & item)
    vg = (tidy.filter(pl.col("Value").is_not_null()).group_by(["Wafer ID", "Item"])
          .agg(pl.col("Value").mean().alias("mean"), pl.col("Value").median().alias("median")))
    med_items = [i for i in items if item_agg[i] == "median"]
    vg = vg.with_columns(pl.when(pl.col("Item").is_in(med_items)).then(pl.col("median")).otherwise(pl.col("mean")).alias("v"))
    pv = vg.pivot(on="Item", index="Wafer ID", values="v")
    wide = wide.join(pv, on="Wafer ID", how="left")
    for i in items:
        if i not in wide.columns:
            wide = wide.with_columns(pl.lit(None, dtype=pl.Float64).alias(i))
        blk = items_df.filter(pl.col("Item") == i)["Block"][0]
        wcols.append({"name": i, "type": "number", "role": "measure", "agg": item_agg[i], "block": blk})
    for i in [x for x in items if x in has_inv]:
        cnt = tidy.filter(pl.col("Item") == i).group_by("Wafer ID").agg(pl.len().alias("_n"), pl.col("Invalid").sum().alias("_i"))
        cnt = cnt.rename({"_n": f"{i} #n", "_i": f"{i} #invalid"})
        wide = wide.join(cnt, on="Wafer ID", how="left")
        wcols.append({"name": f"{i} #invalid", "type": "number", "role": "measure", "count": True})
        wcols.append({"name": f"{i} #n", "type": "number", "role": "measure", "count": True})
    wide = wide.select([c["name"] for c in wcols]).with_columns([pl.col(c["name"]).cast(pl.Float64) for c in wcols if c["type"] == "number"])

    # within-wafer σ: last value per (wafer, site, item); needs ≥ 3 sites
    s2 = (tidy.filter(pl.col("Value").is_not_null()).with_columns(pl.col("Site").fill_null("null"))
          .unique(subset=["Wafer ID", "Site", "Item"], keep="last", maintain_order=True))
    sd = (s2.group_by(["Wafer ID", "Item"]).agg(pl.col("Value").std().alias("sd"), pl.len().alias("n"))
          .filter(pl.col("n") >= 3).pivot(on="Item", index="Wafer ID", values="sd"))
    sdj = wide.select("Wafer ID").join(sd, on="Wafer ID", how="left")
    wiw = {i: _enc_series(sdj[i], "number") for i in items if i in sdj.columns and sdj[i].null_count() < sdj.height}
    info = {"invalid": invalid, "nSite": tidy.height, "nRowsRaw": tidy.height, "collapsed": True, "waferCol": "Wafer ID",
            "specItems": sum(1 for s in specs.values() if s["lsl"] is not None or s["usl"] is not None or s["target"] is not None)}
    return {"format": "long", "ds": _payload(d.get("name", "data") + " · by wafer", "wafer", wide, wcols), "wiw": wiw, "wiwKey": "Wafer ID", "specs": specs, "info": info}


def build(raw: RawSheet, d: dict) -> dict:
    return build_long(raw, d) if d.get("format") == "long" else build_wide(raw, d)
