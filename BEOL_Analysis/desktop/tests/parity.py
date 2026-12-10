"""Parity: the HTML tool's own JS pipeline (file://) vs the Python engine (served page) on the same file.
Compares the wafer-level table, within-wafer σ, specs, the auto config and the resulting report findings."""
import json, math, os, sys, time, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from playwright.sync_api import sync_playwright
from beol_desktop import server

ROOT = pathlib.Path(__file__).resolve().parents[2]
HTML = ROOT / "BEOL_Report.html"
JS_EXTRACT = """() => {
  const S = App.rpt, E = App.rptEngine;
  const ds = S.dsBase, cols = ds.columns.map(c => c.name);
  const enc = v => v instanceof Date ? {d: v.getTime()} : v;
  const items = S.cfg.items.map(i => ({name: i.name}));
  const wiw = E.wiwMap(S.siteDs, items, S.cfg.waferCol);
  const w = {}; for (const [k, m] of wiw) w[k] = [...m.entries()].map(([a, b]) => [String(a), b]);
  const F = {}; for (const k of E.KINDS) F[k] = (S.res && S.res.findings[k] || []).map(f => [f.type, f.cell.item.name, f.cell.group, f.cell.cip, f.cell.level, f.cell.k == null ? null : +f.cell.k.toFixed(6)]);
  return {cols: ds.columns.map(c => [c.name, c.type, c.role]), n: ds.rows.length, rows: ds.rows.map(r => cols.map(c => enc(r[c]))),
    wiw: w, specs: App.state.specs, cfg: {wafer: S.cfg.waferCol, lot: S.cfg.lotCol, date: S.cfg.dateCol, group: S.cfg.groupCol, cond: S.cfg.condCol, base: S.cfg.baseline, cips: S.cfg.cips, mode: S.cfg.mode,
      items: S.cfg.items.map(i => [i.name, i.cat, i.kind, i.metric])}, F, siteLevel: S.siteLevel};
}"""

def load(page, url, path):
    page.goto(url)
    page.set_input_files('#file', path)
    page.wait_for_function("() => App.rpt.cfg && App.rpt.dsBase", timeout=300000)
    page.wait_for_function("() => !document.getElementById('busy').classList.contains('prog') || document.getElementById('busy').hidden", timeout=300000)
    page.wait_for_timeout(500)
    return page.evaluate(JS_EXTRACT)

def close(a, b, tol=1e-9):
    if a is None or b is None: return a is None and b is None
    if isinstance(a, dict) and isinstance(b, dict): return abs(a["d"] - b["d"]) < 1000   # SheetJS drops ms on some CSV rows
    if isinstance(a, dict) or isinstance(b, dict): return False
    if isinstance(a, str) or isinstance(b, str): return a == b
    return abs(a - b) <= max(tol * max(1, abs(a), abs(b)), 0)

def compare(js, py, name):
    bad = []
    if js["cols"] != py["cols"]:
        a = {c[0]: c for c in js["cols"]}; b = {c[0]: c for c in py["cols"]}
        bad.append(f"columns differ: js-only {sorted(set(a)-set(b))[:5]} py-only {sorted(set(b)-set(a))[:5]} meta {[(k, a[k], b[k]) for k in a if k in b and a[k]!=b[k]][:4]}")
    if js["n"] != py["n"]: bad.append(f"rows {js['n']} vs {py['n']}")
    else:
        ci = {c[0]: i for i, c in enumerate(js["cols"])}; pj = {c[0]: i for i, c in enumerate(py["cols"])}
        nb = 0
        for c in ci:
            if c not in pj: continue
            for r in range(js["n"]):
                if not close(js["rows"][r][ci[c]], py["rows"][r][pj[c]]):
                    nb += 1
                    if nb <= 3: bad.append(f"cell [{r}][{c}]: js={js['rows'][r][ci[c]]} py={py['rows'][r][pj[c]]}")
        if nb > 3: bad.append(f"... {nb} differing cells")
    for k in set(js["wiw"]) | set(py["wiw"]):
        a = dict(js["wiw"].get(k, [])); b = dict(py["wiw"].get(k, []))
        if set(a) != set(b) or any(not close(a[x], b[x], 1e-7) for x in a if x in b): bad.append(f"wiw {k}: {len(a)} vs {len(b)}")
    if js["specs"] != py["specs"]:
        sj, sp = js["specs"], py["specs"]
        bad.append(f"specs differ: {[k for k in set(sj)|set(sp) if sj.get(k) != sp.get(k)][:4]}")
    for k in ("wafer","lot","date","group","cond","base","cips","mode"):
        if js["cfg"][k] != py["cfg"][k]: bad.append(f"cfg.{k}: {js['cfg'][k]} vs {py['cfg'][k]}")
    if [i[:2] for i in js["cfg"]["items"]] != [i[:2] for i in py["cfg"]["items"]]: bad.append("cfg.items (name/cat) differ")
    for k in js["F"]:
        a = js["F"][k]; b = py["F"][k]
        if len(a) != len(b) or any(x[:5] != y[:5] or not close(x[5], y[5], 1e-6) for x, y in zip(a, b)): bad.append(f"findings[{k}]: {len(a)} vs {len(b)} (first diff {[ (x,y) for x,y in zip(a,b) if x[:5]!=y[:5] or not close(x[5],y[5],1e-6)][:1]})")
    print(("OK   " if not bad else "FAIL ") + name, f"[{js['n']} wafers, {len(js['cols'])} cols, siteLevel(js)={js['siteLevel']}]")
    for b in bad: print("     -", b)
    return not bad

if __name__ == "__main__":
    files = [str(ROOT / p) for p in sys.argv[1:]] or [str(ROOT / "sample_data" / p) for p in (
        "BEOL_horizontal_by_wafer.xlsx", "BEOL_vertical_by_site.xlsx", "variants/D_long_chamber.xlsx", "variants/C_route_3cond.csv", "variants/F_big_6x6.xlsx", "variants/R_10k.csv", "variants/N_pp30k.xlsx")]
    html = (ROOT / "BEOL_Report.html").read_bytes()
    S, srv, port = server.start(html)
    ok = True
    with sync_playwright() as p:
        br = p.chromium.launch()
        for f in files:
            pg = br.new_page(); pg.on("pageerror", lambda e: print("   pageerror:", e))
            t = time.time(); js = load(pg, HTML.as_uri(), f); t1 = time.time() - t; pg.close()
            pg = br.new_page(); pg.on("pageerror", lambda e: print("   pageerror:", e)); pg.on("console", lambda m: m.type == "error" and print("   console:", m.text[:200]))
            t = time.time(); py = load(pg, f"http://127.0.0.1:{port}/?engine=py", f); t2 = time.time() - t; pg.close()
            ok &= compare(js, py, os.path.basename(f) + f"   (js {t1:.1f}s, python {t2:.1f}s)")
        br.close()
    sys.exit(0 if ok else 1)
