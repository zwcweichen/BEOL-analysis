"""v3.18 內審：by Site value（長表）端到端稽核
A 開發：欄位辨識、同名 item 跨站點、JS／Python 兩條路徑的 site 表一致、K 值與獨立計算一致
B 使用者模擬：照使用流程操作（匯入 → 設定頁／戰報列／Trend 頁切換粒度 → 匯出兩份 PPT）
C 體驗：截圖存到 /tmp/site_audit_*.png 供目視
用法：python tests/site_audit.py [檔案]（預設 sample_data/variants/S_site_long.xlsx）
"""
import sys, os, json, pathlib, zipfile, re, csv, statistics as st
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from playwright.sync_api import sync_playwright
from beol_desktop import server

ROOT = pathlib.Path(__file__).resolve().parents[2]
FILE = sys.argv[1] if len(sys.argv) > 1 else str(ROOT / "sample_data" / "variants" / "S_site_long.xlsx")
OUT = "/tmp/site_audit_out"; os.makedirs(OUT, exist_ok=True)
[os.remove(os.path.join(OUT, f)) for f in os.listdir(OUT) if os.path.isfile(os.path.join(OUT, f))]
res = []
def check(name, ok, detail=""):
    res.append(ok); print(("  ok   " if ok else "  FAIL ") + name + (f"  — {detail}" if detail else ""))

# ---- independent numbers straight from the file (no tool code)
def raw_rows(path):
    if path.endswith(".csv"):
        with open(path, newline="", encoding="utf-8") as f:
            r = csv.reader(f); next(r)
            for x in r: yield x[0], x[1], x[3], x[5], float(x[6]), x[7]
    else:
        from python_calamine import CalamineWorkbook
        rows = CalamineWorkbook.from_path(path).get_sheet_by_index(0).to_python()
        for x in rows[1:]: yield x[0], x[1], x[3], x[5], float(x[6]), str(int(x[7]))
ITEM = ("08461.040 TM3CUCMP_5", "IM_THK_CU"); ITEM1 = ("07820.050 TMCUCMP_5", "IM_THK_CU")
def expect(step_item):
    site = {"FAB15": [], "FAB18": []}; waf = {"FAB15": {}, "FAB18": {}}
    for w, fab, step, item, v, s in raw_rows(FILE):
        if (step, item) != step_item: continue
        site[fab].append(v); waf[fab].setdefault(w, []).append(v)
    wm = {f: [st.fmean(v) for v in waf[f].values()] for f in waf}
    k = lambda d: (st.fmean(d["FAB18"]) - st.fmean(d["FAB15"])) / st.stdev(d["FAB15"])
    return {"k_site": k(site), "n_site": len(site["FAB18"]), "k_wafer": k(wm), "n_wafer": len(wm["FAB18"])}
E2, E1 = expect(ITEM), expect(ITEM1)

CELL = """(nm) => { const S = App.rpt, it = S.res.items.find(i => i.name === nm); if (!it) return null; const g = S.res.groups[0], x = S.res.cells[nm][g][S.cfg.cips[0]];
  return { k: x.k, n: x.n, level: x.level, wiw: x.wiwRatio ?? null, grain: S.grain, rows: S.ds.rows.length }; }"""
STATE = """() => { const S = App.rpt; return { fmt: S.src.format, roles: Object.fromEntries(S.src.columns.map(c => [c.name, c.role])), siteLevel: S.siteLevel, grain: S.grain, cond: S.cfg.condCol, base: S.cfg.baseline, cips: S.cfg.cips,
  items: S.cfg.items.map(i => i.name), wafers: S.dsRaw.rows.length, sites: S.dsSite ? S.dsSite.rows.length : 0, remote: !!S.src.remote, hasRes: !!S.res,
  siteCols: S.dsSite ? S.dsSite.columns.map(c => c.name) : [] }; }"""
SITEDS = """() => { const D = App.rpt.dsSite, its = D.columns.filter(c => c.role === 'measure').map(c => c.name); return D.rows.map(r => [r['Wafer ID'], r.Site, r['FAB Name'], ...its.map(i => r[i])]); }"""
NAME2, NAME1 = f"{ITEM[1]} @ {ITEM[0]}", f"{ITEM1[1]} @ {ITEM1[0]}"
html = (pathlib.Path(__file__).resolve().parents[1] / "beol_desktop" / "web" / "BEOL_Report.html").read_bytes()
big = os.path.getsize(FILE) > 8 << 20
S, srv, port = server.start(html, picker=lambda: {"path": os.path.abspath(FILE), "name": os.path.basename(FILE), "size": os.path.getsize(FILE)}); S.out_dirs = [OUT]
S.native = big   # large file: go through the native-dialog route (Python reads the path), as the desktop app does
tables = {}
with sync_playwright() as p:
    br = p.chromium.launch()
    for label, url in ([("python", f"http://127.0.0.1:{port}/?engine=py")] if big else [("js", (ROOT / "BEOL_Report.html").as_uri()), ("python", f"http://127.0.0.1:{port}/?engine=py")]):
        print(f"[{label} 路徑] {os.path.basename(FILE)}")
        pg = br.new_page(viewport={"width": 1600, "height": 1000}); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("console", lambda m: m.type == "error" and errs.append(m.text[:160]))
        pg.goto(url); pg.wait_for_timeout(500)
        pg.click("label.file-btn") if big else pg.set_input_files("#file", FILE)
        pg.wait_for_function("() => App.rpt.res", timeout=600000); pg.wait_for_timeout(1200)
        s0 = pg.evaluate(STATE)
        # ---- A: 匯入與辨識
        check("判定為長表", s0["fmt"] == "long", s0["fmt"])
        r = s0["roles"]; check("欄位角色：Item Name / Item Value by Site / Site ID / Step ID / Wafer ID", (r.get("Item Name"), r.get("Item Value by Site"), r.get("Site ID"), r.get("Step ID"), r.get("Wafer ID")) == ("item", "value", "site", "station", "wafer"), json.dumps({k: r.get(k) for k in ("Item Name", "Item Value by Site", "Site ID", "Step ID")}, ensure_ascii=False))
        check("同名 item 依 Step 分成兩個", NAME1 in s0["items"] and NAME2 in s0["items"] and "IM_THK_CU" not in s0["items"], f"{len(s0['items'])} 個 item")
        check("比較欄與 BSL／CIP 自動帶出", s0["cond"] == "FAB Name" and s0["base"] == "FAB15" and s0["cips"] == ["FAB18"], f"{s0['cond']}: {s0['base']} vs {s0['cips']}")
        check("可切換 by Site（siteLevel）", s0["siteLevel"] and s0["sites"] == s0["wafers"] * 15, f"{s0['wafers']:,} 片 → {s0['sites']:,} 個量測點")
        check("site 表帶有 Site 與比較欄", "Site" in s0["siteCols"] and "FAB Name" in s0["siteCols"])
        tables[label] = pg.evaluate(SITEDS) if s0["sites"] <= 200000 else None
        # ---- A: 數值（by wafer）
        c = pg.evaluate(CELL, NAME1); check("by Wafer：K 與獨立計算一致（整片偏移 item）", abs(c["k"] - E1["k_wafer"]) < 1e-6 and c["n"] == E1["n_wafer"], f"K {c['k']:+.3f} vs {E1['k_wafer']:+.3f}，N {c['n']}")
        cw2 = pg.evaluate(CELL, NAME2); check("by Wafer：外圈偏移 item 的片內 σ 倍數有算出", cw2["wiw"] is not None and cw2["wiw"] > 1.3, f"K {cw2['k']:+.2f}，WIW ×{cw2['wiw']:.2f}" if cw2["wiw"] else str(cw2))
        # ---- B: 戰報列切換粒度
        check("戰報列有 by Wafer／by Site 切換", pg.locator("#report .grain-seg button").count() == 2)
        pg.screenshot(path=f"/tmp/site_audit_{label}_1_report_wafer.png")
        pg.click("#report [data-grain2=site]"); pg.wait_for_function("() => App.rpt.grain === 'site' && App.rpt.res && document.getElementById('busy').hidden", timeout=300000); pg.wait_for_timeout(900)
        c = pg.evaluate(CELL, NAME1); check("by Site：K 與獨立計算一致（整片偏移 item）", abs(c["k"] - E1["k_site"]) < 1e-6 and c["n"] == E1["n_site"], f"K {c['k']:+.3f} vs {E1['k_site']:+.3f}，N {c['n']:,} 點")
        c = pg.evaluate(CELL, NAME2); check("by Site：K 與獨立計算一致（外圈偏移 item）", abs(c["k"] - E2["k_site"]) < 1e-6 and c["n"] == E2["n_site"], f"K {c['k']:+.3f} vs {E2['k_site']:+.3f}，N {c['n']:,} 點")
        meta = pg.inner_text("#report .meta") if pg.locator("#report .meta").count() else ""
        check("戰報標示量測點數（by Site value）", "by Site value" in meta, meta.replace("\n", " | ")[-60:])
        pg.screenshot(path=f"/tmp/site_audit_{label}_2_report_site.png")
        # ---- B: Trend 頁
        pg.click("#tabs button[data-tab=trend]"); pg.wait_for_timeout(2500)
        check("Trend 頁有切換，且目前為 by Site", pg.locator("#trend .grain-seg button.on").inner_text() == "by Site")
        npts = "() => { const p = document.querySelector('#trend .js-plotly-plot'); return p ? p.data.reduce((a, t) => a + ((t.x || t.y || []).length), 0) : 0; }"
        n_site = pg.evaluate(npts); pg.screenshot(path=f"/tmp/site_audit_{label}_3_trend_site.png")
        pg.click("#trend [data-grain2=wafer]"); pg.wait_for_function("() => App.rpt.grain === 'wafer' && document.getElementById('busy').hidden", timeout=300000); pg.wait_for_timeout(2500)
        check("切回 by Wafer 後仍停在 Trend 頁", pg.evaluate("() => document.querySelector('#tabs button.active').dataset.tab === 'trend'"))
        n_waf = pg.evaluate(npts); check("Trend 圖的點數隨粒度改變（大資料時縮圖抽樣到相同上限）", (n_site > n_waf > 0) or (n_site == n_waf > 1000), f"by Site {n_site:,} 點、by Wafer {n_waf:,} 點（縮圖有抽樣上限）")
        pg.screenshot(path=f"/tmp/site_audit_{label}_4_trend_wafer.png")
        # ---- B: 設定頁
        pg.click("#tabs button[data-tab=setup]"); pg.wait_for_timeout(500)
        check("設定頁 by Site value 可按", pg.locator("#setup [data-grain=site]").is_enabled())
        # ---- B: PPT 兩種粒度（只在 python 路徑：需要本機服務存檔）
        if label == "python":
            def ppt(btn):
                pg.evaluate("() => { App.remote.lastSaved = null; }"); pg.click(btn); pg.wait_for_function("() => !!App.remote.lastSaved", timeout=600000)
                f = pg.evaluate("() => App.remote.lastSaved"); z = zipfile.ZipFile(f)
                return f, " ".join(re.findall(r"<a:t>([^<]*)</a:t>", "".join(z.read(n).decode("utf-8", "ignore") for n in z.namelist() if n.startswith("ppt/slides/slide"))))
            f, txt = ppt("#btnPpt"); check("PPT 戰報（by Wafer）：單位為 pcs", "pcs" in txt and "pts" not in txt and "by Site value" not in txt, os.path.basename(f))
            f, txt = ppt("#btnPptStack"); check("PPT 排排站（by Wafer）：以片計", "片" in txt and "by Site value" not in txt, os.path.basename(f))
            pg.click("#tabs button[data-tab=report]"); pg.wait_for_timeout(400)
            pg.click("#report [data-grain2=site]"); pg.wait_for_function("() => App.rpt.grain === 'site' && document.getElementById('busy').hidden", timeout=300000); pg.wait_for_timeout(600)
            f, txt = ppt("#btnPpt"); check("PPT 戰報（by Site）：標示 by Site value、單位為 pts", "by Site value" in txt and "pts" in txt, os.path.basename(f))
            f, txt = ppt("#btnPptStack"); check("PPT 排排站（by Site）：標示 by Site value、以點計", "by Site value" in txt and "點" in txt, os.path.basename(f))
        pend = pg.evaluate("() => { const b = document.querySelector('#tabs button[data-tab=prep] .badge, #prepBadge'); return (b && !b.hidden && b.textContent.trim()) || ''; }")
        check("by Site 時不把量測點當成重複 wafer", pg.evaluate("() => App.rpt.grain === 'site' ? (App.rpt.prepScan.dups.length === 0) : true"), f"前處理待確認：{pend or '無'}")
        check("過程沒有程式錯誤", not errs, "; ".join(errs[:2]))
        pg.close()
    br.close()
if len(tables) == 2 and all(tables.values()):
    a, b = tables["js"], tables["python"]
    same = len(a) == len(b) and all(x[:3] == y[:3] and all((u is None and v is None) or (u is not None and v is not None and abs(u - v) < 1e-9) for u, v in zip(x[3:], y[3:])) for x, y in zip(a, b))
    print("[兩條路徑比對]"); check("JS 與 Python 產生的 wafer × site 表逐格一致", same, f"{len(a):,} 列")
print(f"\n結果：{sum(res)} / {len(res)} 通過；獨立計算：整片偏移 item K(wafer) {E1['k_wafer']:+.2f}、K(site) {E1['k_site']:+.2f}；外圈偏移 item K(wafer) {E2['k_wafer']:+.2f}、K(site) {E2['k_site']:+.2f}")
sys.exit(0 if all(res) else 1)
