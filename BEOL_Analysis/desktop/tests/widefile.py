"""Very wide sheet end-to-end: scan → column picker → load only the chosen columns → report. Usage: python tests/widefile.py <file> <text to search for the condition column>"""
import sys, time, pathlib, resource, json, os
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from playwright.sync_api import sync_playwright
from beol_desktop import server
path, find = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else "")
html = (pathlib.Path(__file__).resolve().parents[1] / "beol_desktop" / "web" / "BEOL_Report.html").read_bytes()
S, srv, port = server.start(html, picker=lambda: {"path": path, "name": os.path.basename(path), "size": os.path.getsize(path)})
S.native = True
with sync_playwright() as p:
    br = p.chromium.launch(); pg = br.new_page(viewport={"width": 1600, "height": 1000})
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("console", lambda m: m.type == "error" and errs.append(m.text[:200]))
    pg.goto(f"http://127.0.0.1:{port}/"); pg.wait_for_timeout(600)
    t = time.time(); pg.click("label.file-btn")
    pg.wait_for_selector(".cpick", timeout=600000); t_scan = time.time() - t
    print("picker after", round(t_scan, 1), "s:", pg.inner_text("#cpCnt"), "|", pg.inner_text(".cp-h"))
    pg.screenshot(path="/tmp/pick1.png")
    if find:
        pg.fill("#cpQ", find); pg.wait_for_timeout(300)
        print("search rows:", pg.locator(".cp-row").count()); pg.locator(".cp-row input").first.check(); pg.screenshot(path="/tmp/pick2.png")
    print("after pick:", pg.inner_text("#cpCnt"))
    t = time.time(); pg.click("#cpOk")
    pg.wait_for_function("() => App.rpt.res || (App.rpt.cfg && !document.getElementById('busy').classList.contains('prog'))", timeout=900000)
    info = pg.evaluate("""() => { const S = App.rpt; return { chip: document.getElementById('fileChip').textContent, wafers: S.ds.rows.length, cols: S.ds.columns.length, items: S.cfg.items.length,
      cond: S.cfg.condCol, base: S.cfg.baseline, cips: S.cfg.cips, picked: S.src.remote.picked, hasRes: !!S.res, sparse: (S.cfg.items.find(i => i.name.startsWith('Rc_V6')) || {}).n,
      hl: S.res ? App.rptEngine.KINDS.flatMap(k => S.res.findings[k]).slice(0, 4).map(f => [f.cell.item.name, f.cell.cip, f.cell.level, f.cell.k && +f.cell.k.toFixed(2)]) : [] }; }""")
    print(json.dumps(info, ensure_ascii=False)); print("load+report", round(time.time() - t, 1), "s; python peak MB", resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024, "errors", errs[:3])
    pg.wait_for_timeout(800); pg.screenshot(path="/tmp/wide_report.png")
    pg.click("#tabs button[data-tab=setup]"); pg.wait_for_timeout(400); print("repick button:", pg.locator("#sRepick").count())
    br.close()
