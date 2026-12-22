"""Apply the column definitions decided in the browser (same JS importer as the HTML tool) to the full table.

Port of src/js/transform.js (fromWide / fromLong) and engine.js E.toWafer / E.wiwMap on numpy — wafer-level result only:
the site-level rows stay in Python, the browser receives the wafer table plus within-wafer σ per item.
"""
from __future__ import annotations

import datetime as _dt
import re
import numpy as np
from .data import RawSheet, NUM_RE, ms_of

SITE_CELLS_MAX = 12_000_000   # wafer × site table offered for "by Site value" up to this many cells (points × items)
SITE_ROWS_MAX = 150_000   # above this a by-site wide table is averaged per wafer in Python (σ within wafer is kept)
NAN = float("nan")


# ---------------------------------------------------------------- typing (mirror of App.toNumber / App.toDate / String(v))
def _num_cell(v):
    t = type(v)
    if t is int or t is bool:
        return float(v)
    if t is str:
        s = v.strip().replace(",", "")
        return float(s) if s and NUM_RE.match(s) else NAN
    if isinstance(v, _dt.datetime):
        return ms_of(v)
    return NAN


def num_col(col) -> np.ndarray:
    f = _num_cell
    a = np.array([v if type(v) is float else f(v) for v in col], dtype=np.float64)
    a[~np.isfinite(a)] = np.nan
    return a


_P1 = re.compile(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,3}))?)?)?")
_P2 = re.compile(r"^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?")
_P3 = re.compile(r"^(\d{4})(\d{2})(\d{2})(?:[ T]?(\d{2}):?(\d{2})(?::?(\d{2}))?)?$")
_P4 = re.compile(r"^(\d{4})年(\d{1,2})月(\d{1,2})日?(?:\s*(\d{1,2}):(\d{2}))?")


def _mk(y, mo, d, hh=0, mi=0, ss=0, ms=0):
    if y < 1900 or y > 2200 or mo < 1 or mo > 12 or d < 1 or d > 31:
        return NAN
    try:
        return ms_of(_dt.datetime(y, mo, d, hh, mi, ss)) + ms
    except ValueError:
        return NAN


def _dt_cell(v):
    t = type(v)
    if isinstance(v, _dt.datetime):
        return ms_of(v)
    if isinstance(v, _dt.date):
        return ms_of(_dt.datetime(v.year, v.month, v.day))
    if t is float or t is int:
        return float(round((v - 25569) * 86400000)) if 20000 < v < 80000 else NAN   # Excel serial date
    if t is not str:
        return NAN
    s = v.strip()
    if not s:
        return NAN
    i = lambda x: int(x) if x else 0
    m = _P1.match(s)
    if m:
        return _mk(int(m[1]), int(m[2]), int(m[3]), i(m[4]), i(m[5]), i(m[6]), int(m[7].ljust(3, "0")) if m[7] else 0)
    m = _P2.match(s)
    if m:
        a, b = int(m[1]), int(m[3])
        dmy = a > 12 or (b <= 12 and m[2] != "/")
        return _mk(int(m[4]), b if dmy else a, a if dmy else b, i(m[5]), i(m[6]), i(m[7]))
    m = _P3.match(s)
    if m:
        return _mk(int(m[1]), int(m[2]), int(m[3]), i(m[4]), i(m[5]), i(m[6]))
    m = _P4.match(s)
    if m:
        return _mk(int(m[1]), int(m[2]), int(m[3]), i(m[4]), i(m[5]))
    return NAN


def dt_col(col) -> np.ndarray:
    f = _dt_cell
    return np.array([f(v) for v in col], dtype=np.float64)


def _txt_cell(v):
    t = type(v)
    if t is str:
        s = v.strip()
        return s if s else None
    if v is None:
        return None
    if t is float:
        if v != v:
            return None
        return str(int(v)) if v == int(v) and abs(v) < 1e15 else repr(v)   # 12.0 → "12" as JS String(12)
    if t is bool:
        return "true" if v else "false"
    if isinstance(v, _dt.datetime):
        return v.strftime("%Y/%m/%d %H:%M:%S")
    if isinstance(v, _dt.date):
        return v.strftime("%Y/%m/%d 00:00:00")
    return str(v)


def txt_col(col) -> np.ndarray:
    f = _txt_cell
    out = np.empty(len(col), dtype=object)
    out[:] = [f(v) for v in col]
    return out


def typed(raw: RawSheet, c: dict):
    col = raw.cols[c["idx"]] if c["idx"] < len(raw.cols) else [None] * raw.nrows
    return num_col(col) if c["type"] == "number" else dt_col(col) if c["type"] == "datetime" else txt_col(col)


def _natkey(s):
    """natural order: 'S2' < 'S10', numbers before text (mirror of E.natCmp for site ids)"""
    return [(0, float(p)) if p.replace(".", "", 1).isdigit() else (1, p.lower()) for p in re.findall(r"\d+\.?\d*|\D+", str(s))]


# ---------------------------------------------------------------- group helpers
def factorize(values):
    """codes (−1 for missing) and uniques in order of first appearance"""
    d = {}
    sd = d.setdefault
    codes = np.fromiter((-1 if (v is None or v != v) else sd(v, len(d)) for v in values), dtype=np.int64, count=len(values))
    return codes, list(d)


def gcount(codes, G, mask=None):
    c = codes if mask is None else codes[mask]
    return np.bincount(c[c >= 0], minlength=G)


def gmean(codes, x, G):
    m = (codes >= 0) & ~np.isnan(x)
    cnt = np.bincount(codes[m], minlength=G)
    s = np.bincount(codes[m], weights=x[m], minlength=G)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(cnt > 0, s / cnt, np.nan), cnt


def gstd(codes, x, G, min_n=3):
    mean, cnt = gmean(codes, x, G)
    m = (codes >= 0) & ~np.isnan(x)
    d = x[m] - mean[codes[m]]
    ss = np.bincount(codes[m], weights=d * d, minlength=G)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(cnt >= max(2, min_n), np.sqrt(ss / (cnt - 1)), np.nan)


def gmedian(codes, x, G):
    m = (codes >= 0) & ~np.isnan(x)
    c, v = codes[m], x[m]
    o = np.lexsort((v, c))
    c, v = c[o], v[o]
    cnt = np.bincount(c, minlength=G)
    start = np.cumsum(cnt) - cnt
    out = np.full(G, np.nan)
    ok = cnt > 0
    lo, hi = start[ok] + (cnt[ok] - 1) // 2, start[ok] + cnt[ok] // 2
    out[ok] = (v[lo] + v[hi]) / 2
    return out


def first_index(codes, G, mask=None):
    """index of the first row of each group (−1 if none)"""
    idx = np.flatnonzero(codes >= 0 if mask is None else (codes >= 0) & mask)
    out = np.full(G, -1, dtype=np.int64)
    out[codes[idx][::-1]] = idx[::-1]
    return out


def take(arr, idx):
    """arr[idx] with −1 → missing"""
    if arr.dtype == object:
        out = np.empty(len(idx), dtype=object)
        ok = idx >= 0
        out[ok] = arr[idx[ok]]
        return out
    out = np.full(len(idx), np.nan)
    ok = idx >= 0
    out[ok] = arr[idx[ok]]
    return out


def notnull(arr):
    return ~np.isnan(arr) if arr.dtype != object else np.fromiter((v is not None for v in arr), dtype=bool, count=len(arr))


# ---------------------------------------------------------------- output encoding
def enc(arr, typ: str):
    if arr.dtype == object:
        return arr.tolist()
    lst = arr.tolist()
    if typ == "datetime":
        return [None if v != v else int(v) for v in lst]
    return [None if v != v else v for v in lst]


def _payload(name, kind, data: dict, cols, n):
    return {"name": name, "kind": kind, "columns": cols, "n": n, "data": {c["name"]: enc(data[c["name"]], c["type"]) for c in cols}}


def _pick_wafer(cols):
    w = next((c for c in cols if c["role"] == "wafer"), None) or next((c for c in cols if c["type"] == "text" and re.search("wafer", c["name"], re.I)), None) or next((c for c in cols if c["type"] == "text"), None)
    return w["name"] if w else None


# ---------------------------------------------------------------- wide
def build_wide(raw: RawSheet, d: dict) -> dict:
    cols = [c for c in d["columns"] if c["role"] != "ignore"]
    inv_abs = float(d.get("invalidAbs", 1e30))
    n = raw.nrows
    T, invalid = {}, 0
    for c in cols:
        a = typed(raw, c)
        if c["role"] == "measure" and c["type"] == "number":
            with np.errstate(invalid="ignore"):
                bad = np.abs(a) >= inv_abs
            k = int(bad.sum())
            if k:
                invalid += k
                a[bad] = np.nan
        T[c["name"]] = a
    dscols = [{"name": c["name"], "type": c["type"], "role": c["role"]} for c in cols]
    wafer = _pick_wafer(dscols)
    collapsed, wiw, out, n_out = False, {}, T, n
    if wafer and n > SITE_ROWS_MAX:
        codes, uniq = factorize(T[wafer].tolist())
        G = len(uniq)
        if G and n / G > 1.5:   # by-site table: one row per wafer (mean of numbers, first row for the rest), σ within wafer kept
            collapsed = True
            fi = first_index(codes, G)
            out = {}
            for c in dscols:
                a = T[c["name"]]
                if c["name"] == wafer:
                    out[wafer] = take(a, fi)
                elif c["type"] == "number":
                    out[c["name"]] = gmean(codes, a, G)[0]
                    sd = gstd(codes, a, G)
                    if not np.all(np.isnan(sd)):
                        wiw[c["name"]] = enc(sd, "number")
                else:
                    out[c["name"]] = take(a, fi)
            n_out = G
    info = {"invalid": invalid, "nSite": n, "nRowsRaw": n, "collapsed": collapsed, "waferCol": wafer}
    return {"format": "wide", "ds": _payload(d.get("name", "data"), "wafer", out, dscols, n_out), "wiw": wiw, "wiwKey": wafer, "specs": {}, "info": info}


# ---------------------------------------------------------------- long
def build_long(raw: RawSheet, d: dict) -> dict:
    C = d["columns"]
    inv_abs = float(d.get("invalidAbs", 1e30))
    n = raw.nrows
    cache = {}

    def col(c, as_text=False):
        if c is None:
            return None
        key = (c["idx"], as_text)
        if key not in cache:
            cache[key] = txt_col(raw.cols[c["idx"]]) if as_text else typed(raw, c)
        return cache[key]

    def find(role, block):
        return next((c for c in C if c["role"] == role and (c.get("block") or "") == block), None)

    wafer_c = next((c for c in C if c["role"] == "wafer"), None)
    if wafer_c is None:
        raise NotLong("長表需要指定 Wafer ID 欄位")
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
        raise NotLong("找不到完整的 Item name + Value 組合")

    def coalesce(*arrs):
        arrs = [a for a in arrs if a is not None]
        if not arrs:
            return None
        out = arrs[0].copy()
        for a in arrs[1:]:
            m = ~notnull(out)
            out[m] = a[m]
        return out

    obj_none = lambda: np.full(n, None, dtype=object)
    f_nan = lambda: np.full(n, np.nan)
    wafer = col(wafer_c)
    wafer_ok = notnull(wafer)
    parts = []
    for bi, b in enumerate(blocks):
        item = col(b["item"], as_text=True)
        keep = np.flatnonzero(wafer_ok & notnull(item))
        station = coalesce(col(b["station"], True), col(shared["station"], True))
        has_station = notnull(station) if station is not None else np.zeros(n, dtype=bool)
        station = np.full(n, b["name"], dtype=object) if station is None else np.where(notnull(station), station, b["name"]).astype(object)
        time = coalesce(col(b["time"]) if b["time"] and b["time"]["type"] == "datetime" else None, col(shared["time"]) if shared["time"] and shared["time"]["type"] == "datetime" else None)
        lot = coalesce(col(b["lot"], True), col(shared["lot"], True))
        val = col(b["value"]) if b["value"]["type"] == "number" else f_nan()
        numf = lambda c: col(c) if c is not None and c["type"] == "number" else f_nan()
        p = {
            "_r": keep, "_b": np.full(len(keep), bi, dtype=np.int64),
            "wafer": wafer[keep], "lot": (lot if lot is not None else obj_none())[keep], "block": np.full(len(keep), b["name"], dtype=object),
            "station": station[keep], "has_station": has_station[keep], "time": (time if time is not None else f_nan())[keep], "item": item[keep],
            "site": (col(b["site"], True) if b["site"] else obj_none())[keep], "raw": val[keep],
            "lsl": numf(b["lsl"])[keep], "target": numf(b["target"])[keep], "usl": numf(b["usl"])[keep],
            "unit": (col(b["unit"], True) if b["unit"] else obj_none())[keep],
        }
        for c in cond:
            p["cond::" + c["name"]] = col(c)[keep]
        parts.append(p)
    tidy = {k: np.concatenate([p[k] for p in parts]) for k in parts[0]}
    if len(parts) > 1:
        o = np.lexsort((tidy["_b"], tidy["_r"]))
        tidy = {k: v[o] for k, v in tidy.items()}
    N = len(tidy["_r"])

    # item name collisions across blocks → "block:item"
    icodes, inames = factorize(tidy["item"].tolist())
    multi_blocks = np.zeros(len(inames), dtype=bool)
    if len(blocks) > 1:
        pairs = np.unique(icodes * len(blocks) + tidy["_b"])
        nb = np.bincount(pairs // len(blocks), minlength=len(inames))
        if (nb > 1).any():
            multi_blocks = nb > 1
            multi = nb[icodes] > 1
            it = tidy["item"].copy()
            it[multi] = [f"{b}:{i}" for b, i in zip(tidy["block"][multi], tidy["item"][multi])]
            tidy["item"] = it
            icodes, inames = factorize(it.tolist())
    # the same Item Name measured at more than one Step / Station is one item per step (mirror of transform.js v3.18)
    if tidy["has_station"].any():
        hs = np.flatnonzero(tidy["has_station"])
        stc, stn = factorize([str(x) for x in tidy["station"][hs]])
        kb = icodes[hs]      # after the block prefix an item name already belongs to one block
        pairs = np.unique(kb * len(stn) + stc)
        ns = np.bincount(pairs // len(stn), minlength=len(inames))
        if (ns > 1).any():
            sel = hs[ns[icodes[hs]] > 1]
            it = tidy["item"].copy()
            it[sel] = [f"{i} @ {st}" for st, i in zip(tidy["station"][sel], tidy["item"][sel])]
            tidy["item"] = it
            icodes, inames = factorize(it.tolist())
    I = len(inames)
    with np.errstate(invalid="ignore"):
        bad = np.abs(tidy["raw"]) >= inv_abs
    value = tidy["raw"].copy()
    value[bad] = np.nan
    invalid = int(bad.sum())

    # specs: first non-null per item
    specs = {}
    sp = {k: take(tidy[k], first_index(icodes, I, notnull(tidy[k]))) for k in ("lsl", "target", "usl", "unit")}
    f2 = lambda v: None if v != v else float(v)
    for i, name in enumerate(inames):
        specs[name] = {"unit": sp["unit"][i] or "", "lsl": f2(sp["lsl"][i]), "target": f2(sp["target"][i]), "usl": f2(sp["usl"][i])}
    item_block = take(tidy["block"], first_index(icodes, I)).tolist()
    agg_of = {b["name"]: b["agg"] for b in blocks}
    item_agg = [agg_of[b] for b in item_block]
    inv_items = np.bincount(icodes[bad], minlength=I) > 0

    wcodes, wuniq = factorize(tidy["wafer"].tolist())
    W = len(wuniq)
    data, wcols = {}, []
    data["Wafer ID"] = np.array(wuniq, dtype=object) if wafer.dtype == object else np.array(wuniq, dtype=np.float64)
    wcols.append({"name": "Wafer ID", "type": "text", "role": "wafer"})
    # lot: earliest / latest by time (stable)
    lot_ok = np.flatnonzero(notnull(tidy["lot"]))
    t0 = np.nan_to_num(tidy["time"][lot_ok], nan=0.0)
    o = lot_ok[np.argsort(t0, kind="stable")]
    wl, lots = wcodes[o], tidy["lot"][o]
    first_lot, last_lot = np.full(W, None, dtype=object), np.full(W, None, dtype=object)
    first_lot[wl[::-1]] = lots[::-1]
    last_lot[wl] = lots
    lcodes, _ = factorize(lots.tolist())
    lo, hi = np.full(W, np.iinfo(np.int64).max), np.full(W, -1)
    np.minimum.at(lo, wl, lcodes)
    np.maximum.at(hi, wl, lcodes)
    lot_changes = bool(((hi >= 0) & (lo != hi)).any())
    data["Lot ID"] = first_lot
    wcols.append({"name": "Lot ID", "type": "text", "role": "lot"})
    if lot_changes:
        data["Lot ID (最終)"] = last_lot
        wcols.append({"name": "Lot ID (最終)", "type": "text", "role": "lot"})
    for c in cond:
        a = tidy["cond::" + c["name"]]
        data[c["name"]] = take(a, first_index(wcodes, W, notnull(a)))
        wcols.append({"name": c["name"], "type": c["type"], "role": "condition"})
    # station times (earliest per wafer and station)
    tok = np.flatnonzero(~np.isnan(tidy["time"]))
    if len(tok):
        scodes, snames = factorize([str(s) for s in tidy["station"][tok]])
        mat = np.full(W * len(snames), np.inf)
        np.minimum.at(mat, wcodes[tok] * len(snames) + scodes, tidy["time"][tok])
        mat[np.isinf(mat)] = np.nan
        mat = mat.reshape(W, len(snames))
        for j, s in enumerate(snames):
            data[f"{s} 時間"] = mat[:, j].copy()
            wcols.append({"name": f"{s} 時間", "type": "datetime", "role": "time"})
    # item values: mean / median per wafer
    key = wcodes * I + icodes
    ukey, kinv = np.unique(key, return_inverse=True)
    K = len(ukey)
    mean, _ = gmean(kinv, value, K)
    med = gmedian(kinv, value, K) if "median" in item_agg else None
    is_med = np.array([a == "median" for a in item_agg])
    v = np.where(is_med[ukey % I], med, mean) if med is not None else mean
    M = np.full(W * I, np.nan)
    M[ukey] = v
    M = M.reshape(W, I)
    for i, name in enumerate(inames):
        data[name] = M[:, i].copy()
        wcols.append({"name": name, "type": "number", "role": "measure", "agg": item_agg[i], "block": item_block[i]})
    if inv_items.any():
        nrow = np.bincount(key, minlength=W * I).astype(np.float64).reshape(W, I)
        ninv = np.bincount(key[bad], minlength=W * I).astype(np.float64).reshape(W, I)
        for i in np.flatnonzero(inv_items):
            has = nrow[:, i] > 0
            data[f"{inames[i]} #invalid"] = np.where(has, ninv[:, i], np.nan)
            data[f"{inames[i]} #n"] = np.where(has, nrow[:, i], np.nan)
            wcols.append({"name": f"{inames[i]} #invalid", "type": "number", "role": "measure", "count": True})
            wcols.append({"name": f"{inames[i]} #n", "type": "number", "role": "measure", "count": True})
    del M

    # within-wafer σ: last value per (wafer, site, item); needs ≥ 3 sites
    ok = np.flatnonzero(~np.isnan(value))
    scodes, snames = factorize(["null" if s is None else s for s in tidy["site"][ok]])
    k3 = (wcodes[ok] * len(snames) + scodes) * I + icodes[ok]
    _, ridx = np.unique(k3[::-1], return_index=True)
    last = ok[len(ok) - 1 - ridx]
    _, k2 = np.unique(key[last], return_inverse=True)
    uk2 = np.unique(key[last])
    sd = gstd(k2, value[last], len(uk2))
    S = np.full(W * I, np.nan)
    S[uk2] = sd
    S = S.reshape(W, I)
    wiw = {inames[i]: enc(S[:, i], "number") for i in range(I) if not np.all(np.isnan(S[:, i]))}
    # wafer × site table for "by Site value" (v3.18): the wafer's own columns + every item's value at that site
    ds_site, site_note = None, ""
    order = sorted(range(len(snames)), key=lambda j: _natkey(snames[j]))
    rank = np.empty(len(snames), dtype=np.int64)
    rank[order] = np.arange(len(snames))
    ws = wcodes[last] * len(snames) + rank[scodes[len(ok) - 1 - ridx]]
    uws, winv = np.unique(ws, return_inverse=True)
    K2 = len(uws)
    if K2 / max(1, W) > 1.5:
        if K2 * I > SITE_CELLS_MAX:
            site_note = f"by Site value 未提供：{K2:,} 個量測點 × {I:,} 個 item 超過上限"
        else:
            Ms = np.full(K2 * I, np.nan)
            Ms[winv * I + icodes[last]] = value[last]
            Ms = Ms.reshape(K2, I)
            wi = uws // len(snames)
            item_set = set(inames)
            scols = [c for c in wcols if c["name"] not in item_set and not c.get("count")]
            sdata = {c["name"]: data[c["name"]][wi] for c in scols}
            sn = np.array([None if snames[j] == "null" else snames[j] for j in order], dtype=object)
            sdata["Site"] = sn[uws % len(snames)]
            scols = scols + [{"name": "Site", "type": "text", "role": "site"}]
            for i, name in enumerate(inames):
                sdata[name] = Ms[:, i].copy()
                scols.append({"name": name, "type": "number", "role": "measure", "agg": item_agg[i], "block": item_block[i]})
            ds_site = _payload(d.get("name", "data") + " · by site", "site", sdata, scols, K2)
            del Ms
    info = {"invalid": invalid, "nSite": N, "nRowsRaw": N, "collapsed": True, "waferCol": "Wafer ID", "siteNote": site_note,
            "specItems": sum(1 for s in specs.values() if s["lsl"] is not None or s["usl"] is not None or s["target"] is not None)}
    return {"format": "long", "ds": _payload(d.get("name", "data") + " · by wafer", "wafer", data, wcols, W), "dsSite": ds_site, "wiw": wiw, "wiwKey": "Wafer ID", "specs": specs, "info": info}


class NotLong(ValueError):
    pass


def build(raw: RawSheet, d: dict) -> dict:
    if d.get("format") == "long":
        try:
            return build_long(raw, d)
        except NotLong as e:   # headers looked like Item / Value but there is no usable pair → treat as an ordinary wide table
            out = build_wide(raw, d)
            out["info"]["longFallback"] = str(e)
            return out
    return build_wide(raw, d)
