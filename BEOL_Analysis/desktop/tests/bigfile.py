"""End-to-end on a large workbook: page → Python engine → report. Usage: python tests/bigfile.py <file> [--pick]"""
import sys, time, pathlib, resource, json
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from playwright.sync_api import sync_playwright
from beol_desktop import server
path = sys.argv[1]
html = (pathlib.Path(__file__).resolve().parents[1] / "beol_desktop" / "web" / "BEOL_Report.html").read_bytes()
import os
S, srv, port = server.start(html, picker=lambda: {"path": path, "name": os.path.basename(path), "size": os.path.getsize(path)})
S.native = "--pick" in sys.argv
with sync_playwright() as p:
    br = p.chromium.launch(); pg = br.new_page(viewport={"width": 1600, "height": 1000})
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("console", lambda m: m.type == "error" and errs.append(m.text[:200]))
    pg.goto(f"http://127.0.0.1:{port}/"); pg.wait_for_timeout(600)
    t = time.time()
    if S.native: pg.click("label.file-btn")          # native dialog path: no bytes through the browser
    else: pg.set_input_files("#file", path)          # browser path: streamed upload
    pg.wait_for_function("() => App.rpt.res || (App.rpt.cfg && !document.getElementById('busy').classList.contains('prog'))", timeout=900000)
    dt = time.time() - t
    info = pg.evaluate("""() => { const S = App.rpt; return { chip: document.getElementById('fileChip').textContent, ver: document.getElementById('ver').textContent, wafers: S.ds.rows.length,
      items: S.cfg.items.length, wafer: S.cfg.waferCol, cond: S.cfg.condCol, base: S.cfg.baseline, cips: S.cfg.cips, hasRes: !!S.res, info: S.src.remote && S.src.remote.info,
      hl: S.res ? App.rptEngine.KINDS.flatMap(k => S.res.findings[k]).slice(0, 6).map(f => [f.type, f.cell.item.name, f.cell.cip, f.cell.level, f.cell.k && +f.cell.k.toFixed(2)]) : [],
      heap: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null }; }""")
    pg.wait_for_timeout(1500); pg.screenshot(path="/tmp/big_report.png")
    print(json.dumps(info, ensure_ascii=False, indent=1)); print("seconds", round(dt, 1), "python peak MB", resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024, "errors", errs[:3])
    br.close()
