/* app.js — BEOL 分析戰報 UI
 *   module switch (WAT / Inline / Yield) → setup → dashboard report (overview lights + HL master-detail)
 *   → trend matrix → correlation → floating chart windows → export (one-page HTML / PPT)
 */
(function () {
  'use strict';
  const App = window.App;
  const E = App.rptEngine, RU = App.rules;
  const S = (App.rpt = { file: '', src: null, dsRaw: null, ds: null, siteDs: [], links: [], cfg: null, res: null, siteLevel: false, grain: 'wafer', mode: 'wat',
    hl: { wat: 0, inline: 0 }, ov: 'mean', dens: 'auto', rowf: { abn: false, layers: [] }, hlf: { lv: 'all', group: '' }, collapsed: new Set(), trend: { mode: 'abn', x: 'seq', by: '' }, corr: { y: null, x: null, group: '全部' }, qt: { mode: 'abn' } });
  App.VERSION = '3.18';
  /** 知識庫建議開關（預設關）：關 = 建議檢查只列資料能互相對照的 item（同層／鄰層 inline、WAT、yield、機台），不給物理原因；開 = 加上知識庫的檢查與機制 */
  S.kbOn = !!App.store.get('rpt-kb-on', false);
  const $ = (id) => document.getElementById(id);
  const esc = App.esc;
  const CIPC = ['#1f3fbf', '#e8590c', '#0f9d8a', '#b5179e', '#6741d9'];
  const BSLC = '#7b8694';
  const MOD = { wat: 'WAT', inline: 'Inline', yield: 'Yield' };
  const short = (n) => RU.parseName(n).short;
  const unit = (n) => RU.parseName(n).unit;
  const fmtK = E.fmtK, pct = E.pct;
  const f4 = (v) => (typeof v === 'number' && isFinite(v) ? (Math.abs(v) < 1e-3 && v !== 0 ? v.toExponential(3) : String(+v.toPrecision(4))) : '—');
  // ---- v3.4 condition style: draw order (first = top layer), colours, highlight — one global setting, every chart follows
  const VIS_KEY = 'rpt-vis';
  const defColor = (c) => (c === S.cfg.baseline ? BSLC : CIPC[Math.max(0, S.cfg.cips.indexOf(c)) % CIPC.length]);
  const condColor = (c) => (S.vis && S.vis.colors[c]) || defColor(c);
  const cipColor = condColor;
  /** (re)build S.vis from cfg: saved colours / order by condition name; default order = CIPs in cfg order, BSL at the bottom */
  function visInit() {
    const saved = App.store.get(VIS_KEY, { colors: {}, order: [] }) || { colors: {}, order: [] };
    const conds = [...S.cfg.cips, S.cfg.baseline];
    const order = [...(saved.order || []).filter((x) => conds.includes(x)), ...conds.filter((x) => !(saved.order || []).includes(x))];
    S.vis = { order, colors: Object.fromEntries(conds.filter((x) => saved.colors && saved.colors[x]).map((x) => [x, saved.colors[x]])), hi: new Set() };
  }
  const visSave = () => { const old = App.store.get(VIS_KEY, { colors: {}, order: [] }) || { colors: {}, order: [] }; App.store.set(VIS_KEY, { colors: { ...(old.colors || {}), ...S.vis.colors }, order: S.vis.order }); };
  const visRank = (c) => { const i = S.vis ? S.vis.order.indexOf(c) : -1; return i < 0 ? 999 : i; };
  /** tag a trace with its condition so live restyle / reorder can find it; legendrank keeps the legend in layer order */
  const tag = (tr, cond, role) => { tr.meta = { ...(tr.meta || {}), cond, role }; if (tr.showlegend !== false) tr.legendrank = 1000 + visRank(cond); return tr; };
  /** order traces for drawing: untagged (bands, reference lines) first, then conditions from bottom layer to top layer */
  const orderTraces = (data) => data.map((t, i) => ({ t, i, r: t.meta && t.meta.cond ? -visRank(t.meta.cond) : -1e6 })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.t);
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
  const LVZH = { green: '綠', yellow: '黃', orange: '橘', na: '—' };
  const isAbnL = (l) => l === 'yellow' || l === 'orange';
  /** the one number shown in a light: K (σ), fold (×) or fail-rate difference (%pt) */
  const shiftTxt = (x) => (x.metric === 'rate' ? (x.level === 'na' ? (x.failC ? `${x.failC}片≠${f4(x.item.target)}` : '—') : `=${f4(x.item.target)}`) : x.level === 'na' ? '—' : x.metric === 'fold' ? `×${x.fold.toFixed(1)}` : fmtK(x.k));
  const itemOf = (name) => S.cfg.items.find((i) => i.name === name);
  const allFindings = () => E.KINDS.flatMap((k) => S.res.findings[k]);
  const varTxt = (f) => `${f.which === 'wiw' ? '片內' : 'W2W'} σ ×${(f.which === 'wiw' ? f.cell.wiwRatio : f.cell.sdRatio).toFixed(1)}`;
  const fTxt = (f) => (f.type === 'var' ? varTxt(f) : f.varOf ? `${shiftTxt(f.cell)}，${varTxt(f.varOf)}` : shiftTxt(f.cell));
  /** "Rc_V12 @ TMTQ11：FAB15 Via 導通變差（K +2.33σ）" → "FAB15 Via 導通變差" */
  const multiCip = (c) => c.cips.length > 1;
  const meaning = (dx) => (typeof dx === 'string' ? dx : dx.mean || '');

  // ================================================================ boot
  document.addEventListener('DOMContentLoaded', () => {
    if (!window.XLSX || !window.Plotly) {
      document.body.insertAdjacentHTML('afterbegin', '<div style="padding:12px;background:#fde6d6;color:#9a3412">無法載入程式庫（SheetJS／Plotly）。lite 版需要能連到 cdn.jsdelivr.net；請改用完整版 BEOL_Report.html。</div>');
      return;
    }
    $('ver').textContent = 'v' + App.VERSION + (App.remote && App.remote.on ? ' · 桌面版' : '');
    S.loadFile = loadFile;   // used by remote.js (native file dialog)
    $('file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) loadFile(f); });
    $('kbFile').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) kbImport(f); });
    $('file2').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) linkFile(f); });
    $('btnLink').addEventListener('click', () => $('file2').click());
    $('tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b && !b.disabled) showTab(b.dataset.tab); });
    $('mods').addEventListener('click', (e) => { const b = e.target.closest('button[data-mod]'); if (b && !b.disabled) setMode(b.dataset.mod); });
    $('btnHtml').addEventListener('click', exportHtml);
    $('btnPpt').addEventListener('click', exportPpt);
    $('btnPptStack').addEventListener('click', exportPptStack);
    if ($('pptDetail')) $('pptDetail').onchange = (e) => { S.pptDetail = e.target.value; };
    $('btnPrint').addEventListener('click', printReport);
    $('btnCopy').addEventListener('click', copySummary);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeTopWin(); return; }
      if (current === 'report' && S.res && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) {
        const rows = [...document.querySelectorAll('#report .hl-row')].map((x) => +x.dataset.hl); if (!rows.length) return;
        e.preventDefault(); const k = rows.indexOf(S.hl[S.mode]); selectHL(rows[(k + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]);
      }
    });
    document.addEventListener('click', (e) => {
      const l = e.target.closest('[data-item][data-group][data-cip]');
      if (l && !l.closest('.fwin')) openCell(l.dataset.item, l.dataset.group, l.dataset.cip);
    });
    renderMods(); renderSetup();
  });

  let current = 'setup';
  async function showTab(t) {
    current = t;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
    document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('active', s.id === `tab-${t}`));
    if (t === 'report' && S.dirty?.report) renderReport();
    if (t === 'trend' && S.dirty?.trend) renderTrend();
    if (t === 'corr' && S.dirty?.corr) renderCorr();
    if (t === 'quant' && S.dirty?.qt) renderQuantile();
    if (t === 'kb') renderKB();
    if (t === 'prep') renderPrep();
  }

  // ================================================================ v3.15 fluid layout: draggable divider between the light table and the HL pane
  S.splitW = App.store.get('rpt-split', null);
  function bindSplit(el) {
    const sp = el.querySelector('#ovSplit'), dash = el.querySelector('.dash'); if (!sp || !dash) return;
    const ov = dash.querySelector('.pane.ov'), hp = dash.querySelector('.pane.hl');
    let raf = 0;
    const reflow = () => { raf = 0; if (hp) { hp.classList.toggle('narrow', hp.clientWidth < 700); hp.querySelectorAll('.js-plotly-plot').forEach((p) => { try { Plotly.Plots.resize(p); } catch (e) { /* not drawn yet */ } }); } };
    const setW = (w) => { const max = Math.max(320, dash.clientWidth - 14 - 360); w = Math.round(Math.min(max, Math.max(300, w))); dash.style.setProperty('--ovw', w + 'px'); dash.classList.add('split'); S.splitW = w; if (!raf) raf = requestAnimationFrame(reflow); };
    if (S.splitW) setW(S.splitW);   // clamp a saved width to the current window
    sp.addEventListener('pointerdown', (e) => {
      e.preventDefault(); sp.setPointerCapture(e.pointerId); sp.classList.add('drag'); document.body.classList.add('col-resizing');
      const x0 = e.clientX, w0 = ov.getBoundingClientRect().width;
      const move = (ev) => setW(w0 + ev.clientX - x0);
      const up = () => { sp.removeEventListener('pointermove', move); sp.removeEventListener('pointerup', up); sp.removeEventListener('pointercancel', up); sp.classList.remove('drag'); document.body.classList.remove('col-resizing'); App.store.set('rpt-split', S.splitW); reflow(); };
      sp.addEventListener('pointermove', move); sp.addEventListener('pointerup', up); sp.addEventListener('pointercancel', up);
    });
    sp.addEventListener('dblclick', () => { S.splitW = null; App.store.set('rpt-split', null); dash.classList.remove('split'); dash.style.removeProperty('--ovw'); requestAnimationFrame(reflow); });
  }

  // ================================================================ module switch
  const hasKind = (k) => !!S.cfg && S.cfg.items.some((i) => i.on && i.kind === k);
  function renderMods() {
    document.querySelectorAll('#mods button').forEach((b) => {
      const m = b.dataset.mod;
      b.classList.toggle('on', m === S.mode);
      b.disabled = !S.cfg || !hasKind(m);
      b.title = b.disabled ? (S.cfg ? `資料中沒有 ${MOD[m]} item` : '請先匯入資料') : '';
    });
  }
  function setMode(m) {
    if (m === S.mode) return;
    S.mode = m; S.trend.mode = 'abn';
    renderMods();
    if (S.res) { S.dirty = { report: true, trend: true, corr: true, qt: true }; renderLegend(); showTab(current === 'setup' ? 'report' : current); }
  }


  // ================================================================ data layer: link a second file by wafer id
  async function linkFile(file) {
    if (!S.dsRaw || !S.cfg?.waferCol) { App.toast('請先匯入主要資料', 'err'); return; }
    if (jmpGuard(file)) return;
    try {
      const t0 = performance.now();
      const wb = await App.importer.readFile(file);
      const src = App.importer.createSource(file, wb);
      App.state.datasets = [];
      const { datasets } = App.transform.buildDatasets(src);
      const ds = src.format === 'long' ? (datasets.find((d) => d.kind === 'wafer') || datasets[0]) : datasets[0];   // wide: the table as-is (one or many rows per wafer)
      const mainKeys = new Set(S.dsRaw.rows.map((r) => E.waferKey(r[S.cfg.waferCol])).filter(Boolean));
      const wc = E.findWaferCol(ds, mainKeys);
      if (!wc) { App.toast(`${file.name}：找不到與主檔 wafer id 對應的欄位（主檔格式如 ${esc([...mainKeys][0] || '')}）`, 'err'); return; }
      const col = E.collapseLinked(ds, wc);
      if (!col.columns.length) { App.toast(`${file.name}：除了 wafer id 之外沒有可連結的欄位`, 'err'); return; }
      const rep = E.linkInto(S.dsRaw, S.cfg.waferCol, col, file.name);
      rep.waferCol = wc; rep.pivoted = col.pivoted; rep.collapsed = col.collapsed; rep.rows = ds.rows.length;
      S.links.push(rep);
      // new numeric columns become items (classified by the knowledge base); text columns feed the factor scan
      for (const name of rep.columns) {
        const c = S.dsRaw.columns.find((x) => x.name === name);
        if (c.type !== 'number') continue;
        const n = S.dsRaw.rows.filter((r) => num(r[name]) != null).length;
        if (new Set(S.dsRaw.rows.map((r) => r[name]).filter((v) => v != null)).size < 2) continue;
        const k = RU.classify(name);
        S.cfg.items.push(E.itemSetup({ name, cat: k.cat, conf: k.conf, on: true, n, linked: file.name }, S.dsRaw.rows));
      }
      applyGrain();
      const pct = Math.round(rep.rate * 100);
      App.toast(`已連結 ${file.name}：主檔 ${rep.mainWafers} 片中 ${rep.matched} 片對到（${pct}%），新增 ${rep.columns.length} 個欄位${rep.pivoted ? '（長表已依站點轉成寬表）' : rep.collapsed ? '（多列已壓成每片一列）' : ''}`, pct < 50 ? 'err' : 'ok');
      renderMods();
      if (S.res) generate(); else renderSetup();
      // a check window asked for this import → reopen it on the fresh result with the new columns selectable
      const ro = S.reopenCheck; S.reopenCheck = null;
      if (ro && S.res) { const f2 = S.res.findings[S.mode].find((x) => x.cell.item.name === ro.item && x.cell.group === ro.group && x.cell.cip === ro.cip); if (f2) openCheckWin(f2, ro.opts); }
    } catch (e) { console.error(e); App.toast(`連結失敗：${e.message}`, 'err'); }
  }
  function unlink(label) {
    const rep = S.links.find((l) => l.label === label); if (!rep) return;
    const drop = new Set(rep.columns);
    S.dsRaw.columns = S.dsRaw.columns.filter((c) => !drop.has(c.name));
    S.dsRaw.rows.forEach((r) => drop.forEach((n) => delete r[n]));
    S.cfg.items = S.cfg.items.filter((i) => !drop.has(i.name));
    if (drop.has(S.cfg.groupCol)) S.cfg.groupCol = '';
    S.links = S.links.filter((l) => l !== rep);
    applyGrain(); renderMods();
    if (S.res) generate(); else renderSetup();
  }
  const linkChip = () => (S.links.length ? `<span class="chip lnk" data-golink title="資料層：點一下看連結狀況">資料層：主檔＋${S.links.length} 個連結檔（配對 ${S.links.map((l) => `${Math.round(l.rate * 100)}%`).join('、')}）</span>` : '');

  // ================================================================ load
  // v3.8 import progress: the busy pill becomes a bar with stages (讀取 → 解析 → 整理 → 判斷欄位 → 統計 → 繪圖) so a 30k-row file never looks stuck
  const STAGES = { read: '讀取檔案', parse: '解析試算表', table: '整理資料表', config: '判斷欄位', stats: '統計計算', draw: '畫戰報' };
  const STAGE_ORDER = ['read', 'parse', 'table', 'config', 'stats', 'draw'];
  const paint = () => new Promise((res) => setTimeout(res, 20));
  async function progress(stage, pct, file) {
    const i = STAGE_ORDER.indexOf(stage), base = i / STAGE_ORDER.length, span = 1 / STAGE_ORDER.length;
    const p = pct == null ? base + span * 0.5 : base + span * Math.min(1, pct);
    const b = $('busy'); b.hidden = false; b.classList.add('prog');
    b.innerHTML = `<div class="pl">${esc(STAGES[stage] || stage)}${file ? `　<span class="muted2">${esc(file.name)}${file.size ? ` · ${(file.size / 1048576).toFixed(1)} MB` : ''}</span>` : ''}<span class="pp">${i + 1}/${STAGE_ORDER.length}</span></div><div class="pb"><i style="width:${Math.round(p * 100)}%" class="${pct == null ? 'ind' : ''}"></i></div>`;
    await paint();
  }
  /** v3.12: a JMP data table (.jmp) is a binary format without an open parser — explain the one-line JSL export instead of failing on parse */
  function jmpGuard(file) {
    if (!/\.jmp$/i.test(file.name)) return false;
    App.toast(`${file.name} 是 JMP 資料表（二進位格式）。請在 JMP 以 File ▸ Export 存成 CSV 或 Excel 再匯入；或在 JSL 執行：dt = Open("${file.name}"); dt << Save("${file.name.replace(/\.jmp$/i, '.csv')}");`, 'err', 12000);
    return true;
  }
  async function loadFile(file, sheet) {
    if (jmpGuard(file)) return;
    try {
      const t0 = performance.now();
      const { src, ds, siteDs, dsSite } = await E.load(file, sheet, (st, pct) => progress(st, pct, file));
      await progress('config', null, file);
      S.file = file.name; S._file = file; S.src = src; S.dsRaw = ds; S.dsSite = dsSite || null; S.siteDs = siteDs; S.links = []; S.prep = E.prepDefault(); S.prepItem = null;
      $('btnLink').disabled = false;
      S.cfg = E.autoConfig(ds); itemSel.clear();
      S.mode = S.cfg.mode;
      S.siteLevel = !!S.dsSite || E.dupRatio(ds, S.cfg.waferCol) > 1.5;   // long data: a separate wafer × site table (S.dsSite); wide by-site data: the table itself
      if (S.siteLevel && !S.dsSite && !siteDs.length) S.siteDs = [ds];      // wide by-site table → within-wafer stats from the table itself
      S.grain = 'wafer';
      applyGrain();
      $('fileChip').textContent = src.remote ? `${file.name} · ${src.remote.nRows.toLocaleString()} 列${ds.rows.length !== src.remote.nRows ? `（${ds.rows.length.toLocaleString()} 片）` : ''}` : `${file.name} · ${ds.rows.length.toLocaleString()} 列`;
      $('fileChip').classList.add('ok');
      App.toast(`已讀取 ${file.name}`, 'ok');
      renderMods();
      if (validMsg()) { busy(''); renderSetup(); showTab('setup'); App.toast('部分欄位需要確認，請檢查設定', 'err'); }
      else { await progress('stats', null, file); await generate(); }
      console.info(`load ${file.name}: ${Math.round(performance.now() - t0)} ms`);
    } catch (e) { if (e.cancelled) App.toast(e.message); else { console.error(e); App.toast(`讀取失敗：${e.message}`, 'err'); } } finally { busy(''); $('busy').classList.remove('prog'); }
  }
  function applyGrain() {
    if (S.dsSite) { syncSiteCols(); S.dsBase = S.grain === 'site' ? S.dsSite : S.dsRaw; }
    else S.dsBase = S.siteLevel && S.grain === 'wafer' ? E.toWafer(S.dsRaw, S.cfg.waferCol) : S.dsRaw;
    applyPrep();
  }
  /** long data: columns added to (or removed from) the wafer table after import — linked files — are mirrored onto the wafer × site table */
  function syncSiteCols() {
    const W = S.dsRaw, D = S.dsSite, wc = S.cfg.waferCol; if (!D || !wc) return;
    const own = new Set(D.columns.filter((c) => c.role === 'site' || c.role === 'x' || c.role === 'y').map((c) => c.name));
    const isItem = new Set(D.columns.filter((c) => c.role === 'measure' && !c.linked && !c._fromWafer).map((c) => c.name));
    const want = W.columns.filter((c) => !c.count && !own.has(c.name) && !isItem.has(c.name));
    const have = new Set(D.columns.map((c) => c.name)), wantSet = new Set(want.map((c) => c.name));
    const add = want.filter((c) => !have.has(c.name)), drop = D.columns.filter((c) => c._fromWafer && !wantSet.has(c.name)).map((c) => c.name);
    if (!add.length && !drop.length) return;
    const byW = new Map(W.rows.map((r) => [r[wc], r]));
    for (const r of D.rows) { const w = byW.get(r[wc]); for (const c of add) r[c.name] = w ? w[c.name] : null; for (const n of drop) delete r[n]; }
    D.columns = D.columns.filter((c) => !drop.includes(c.name)).concat(add.map((c) => ({ ...c, _fromWafer: true })));
  }
  /** v3.18 switch between by Wafer mean and by Site value from the report / trend pages (same setting as the setup page) */
  async function setGrain(g) {
    if (!S.siteLevel || S.grain === g || !S.res) return;
    S.grain = g; busy(g === 'site' ? '改用 by Site value 重新計算…' : '改用 by Wafer mean 重新計算…');
    await new Promise((r) => setTimeout(r, 30));
    try { applyGrain(); await generate(); } finally { busy(''); }
  }
  const grainSeg = () => (S.siteLevel ? `<span class="seg sm grain-seg" title="資料粒度：by Wafer＝每片一個平均值（點＝wafer）；by Site＝每個量測點一個值（點＝site，N 是點數）。點燈表、Trend 與匯出的 PPT 都跟著這個設定。"><button data-grain2="wafer" class="${S.grain === 'wafer' ? 'on' : ''}">by Wafer</button><button data-grain2="site" class="${S.grain === 'site' ? 'on' : ''}">by Site</button></span>` : '');
  document.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('[data-grain2]'); if (b) setGrain(b.dataset.grain2); });
  const nUnit = () => (S.grain === 'site' && S.siteLevel ? 'pts' : 'pcs');
  const nWord = () => (S.grain === 'site' && S.siteLevel ? '點' : '片');
  // ================================================================ v3.2 data pre-processing (duplicates / unit scale / extreme outliers) — system warns, user confirms
  const bySite = () => S.grain === 'site' && S.siteLevel;
  const prepEff = (p = S.prep) => (bySite() ? { ...p, dup: 'keep' } : p);   // never merge 'duplicate' wafers when every row is a site
  function applyPrep() {
    if (!S.prep) S.prep = E.prepDefault();
    const base = E.prepScanBase(S.dsBase, S.cfg);
    if (bySite()) base.dups = [];   // v3.18 by Site value: several rows per wafer are the sites, not duplicates
    const dsA = E.applyPrep(S.dsBase, S.cfg, prepEff(), 'pre');
    S.prepScan = { ...base, outliers: E.prepScanOutliers(dsA, S.cfg, S.prep.excl) };
    S.ds = E.applyPrep(S.dsBase, S.cfg, prepEff(), 'all');
    prepBadge();
  }
  /** what still waits for the user's decision */
  function prepPending() {
    const sc = S.prepScan || { dups: [], units: [], outliers: [] }, p = S.prep || E.prepDefault();
    const units = sc.units.filter((u) => p.scale[u.item]?.[u.cond] == null).length;
    const dups = p.dup === 'keep' ? sc.dups.length : 0;
    const outl = sc.outliers.reduce((a, o) => a + o.rows.filter((r) => !r.excluded).length, 0);
    return { units, dups, outl, total: units + dups + outl };
  }
  function prepBadge() {
    const b = document.querySelector('#tabs button[data-tab=prep]'); if (!b) return;
    const n = prepPending().total; b.disabled = !S.dsBase;
    b.innerHTML = `⓪ 前處理${n ? ` <span class="badge">${n}</span>` : ''}`;
  }
  const prepBanner = () => { const n = prepPending(); if (!n.total || S.prep?.ack) return ''; return `<div class="prep-warn">⚠ 前處理有 ${n.total} 項待確認：${[n.units ? `疑似單位不同 ${n.units}` : '', n.dups ? `重複 wafer ${n.dups}` : '', n.outl ? `極端離群值 ${n.outl}` : ''].filter(Boolean).join('、')}<a href="#" data-goprep>查看</a><a href="#" data-ackprep class="muted">已確認，不再提醒</a></div>`; };
  function renderPrep() {
    const host = $('prep'); if (!host) return;
    host.querySelectorAll('.js-plotly-plot').forEach((p) => Plotly.purge(p));
    if (!S.dsBase) { host.innerHTML = '<div class="empty">請先匯入資料</div>'; return; }
    const sc = S.prepScan, p = S.prep, c = S.cfg, n = prepPending();
    const unitRows = sc.units.map((u) => { const f = p.scale[u.item]?.[u.cond]; return `<tr><td>${esc(short(u.item))}</td><td>${esc(u.cond)}</td><td class="mono">${u.ratio != null ? `${f4(u.medC)} / ${f4(u.medB)} = ×${u.ratio >= 100 ? Math.round(u.ratio).toLocaleString() : u.ratio <= 0.01 ? `1/${Math.round(1 / u.ratio).toLocaleString()}` : u.ratio.toFixed(2)}` : `K ${fmtK(u.k)}`}</td>
      <td>${f != null ? `<span class="pill green">已換算 ×${f}</span> <button class="btn sm" data-unscale="${esc(u.item)}|${esc(u.cond)}">取消</button>` : u.factor != null ? `<button class="btn sm primary" data-scale="${esc(u.item)}|${esc(u.cond)}|${u.factor}">CIP 值 ×${u.factor}</button> <span class="muted small">（${esc(u.cond)} 比 BSL 大 ${u.ratio > 1 ? Math.round(u.ratio) : `1/${Math.round(1 / u.ratio)}`} 倍，像是單位不同）</span>` : `<span class="muted small">差異極大（${fmtK(u.k)}），請確認單位與資料來源；若是單位問題請在來源檔修正</span>`}</td></tr>`; }).join('');
    const dupRows = sc.dups.slice(0, 50).map((d) => `<tr><td class="mono">${esc(d.wafer)}</td><td>${d.n}</td><td>${d.diff.length ? esc(d.diff.map(short).join('、')) : '<span class="muted">各 item 數值相同</span>'}</td></tr>`).join('');
    const seg = (k, l) => `<button data-dup="${k}" class="${p.dup === k ? 'on' : ''}">${l}</button>`;
    const outl = sc.outliers, cur = S.prepItem && outl.some((o) => o.item === S.prepItem) ? S.prepItem : outl[0]?.item;
    const o = outl.find((x) => x.item === cur);
    host.innerHTML = `<div class="setup-grid prep">
      <div class="sec"><h3 title="CIP／BSL median 比例落在 10 的整數次方附近，或 |K| > 20"><em>1</em>疑似單位不同 <span class="cnt ${n.units ? 'warn' : ''}">${sc.units.length ? `${n.units} 待確認` : '沒有發現'}</span></h3>
        ${sc.units.length ? `<table class="tstat"><tr><th>item</th><th>條件</th><th>CIP median / BSL median</th><th>處置</th></tr>${unitRows}</table>` : ''}</div>
      <div class="sec"><h3><em>2</em>重複的 wafer <span class="cnt ${n.dups ? 'warn' : ''}">${sc.dups.length ? `${sc.dups.length} 片出現多列` : '沒有發現'}</span></h3>
        ${sc.dups.length ? `<div class="frow"><label>處置</label><span class="seg sm">${seg('keep', '保留全部（當成不同片）')}${seg('mean', '取平均')}${seg('first', '保留第一列')}${seg('drop', '全部移除')}</span></div>
        <table class="tstat"><tr><th>wafer</th><th>列數</th><th>數值不同的 item</th></tr>${dupRows}</table>${sc.dups.length > 50 ? `<div class="muted small">只列前 50 片</div>` : ''}` : ''}</div>
      <div class="sec wide"><h3 title="同組同條件內 |修正 z| > 6（MAD）；成群的尾端不列入"><em>3</em>極端離群值 <span class="cnt ${n.outl ? 'warn' : ''}">${outl.length ? `${n.outl} 點待確認` : '沒有發現'}</span></h3>
        ${outl.length ? `<div class="prep-out"><div class="pl">${outl.map((x) => `<div class="pi ${x.item === cur ? 'on' : ''}" data-pitem="${esc(x.item)}"><b>${esc(short(x.item))}</b><span>${x.rows.length ? `${x.rows.filter((r) => !r.excluded).length} 待確認` : '只有尾端分布'}${x.rows.some((r) => r.excluded) ? ` · 已移除 ${x.rows.filter((r) => r.excluded).length}` : ''}</span></div>`).join('')}</div>
          <div class="pr"><div class="plot" id="prepPlot"></div>
            <div class="tw-ctrl"><button class="btn sm primary" data-pexcl>移除勾選的點</button><button class="btn sm" data-pall>全部勾選</button><button class="btn sm" data-pnone>全部取消</button><span class="spacer"></span><button class="btn sm" data-prestore>還原此 item 已移除的點</button></div>
            <table class="tstat" id="prepTbl"><tr><th></th><th>wafer</th>${c.groupCol ? '<th>組</th>' : ''}<th>條件</th><th>${esc(short(cur))}</th><th>修正 z</th></tr>
              ${!o.rows.length ? `<tr><td colspan="6" class="muted">沒有孤立的極端值</td></tr>` : ''}${o.rows.map((r, i) => `<tr class="${r.excluded ? 'ex' : ''}"><td>${r.excluded ? '<span class="muted">已移除</span>' : `<input type="checkbox" data-pk="${i}" checked>`}</td><td class="mono">${esc(r.wafer)}</td>${c.groupCol ? `<td>${esc(r.group)}</td>` : ''}<td>${esc(r.cond)}</td><td class="mono">${f4(r.value)}</td><td class="mono">${r.z.toFixed(1)}</td></tr>`).join('')}</table>
            ${o.tails?.length ? `<div class="muted small">${o.tails.map(esc).join('；')}</div>` : ''}
            </div></div>` : ''}</div>
    </div>`;
    const redo = () => { applyPrep(); if (S.res) generate(); else renderPrep(); };   // generate() re-renders this tab through showTab
    host.querySelectorAll('[data-scale]').forEach((b) => (b.onclick = () => { const [it, cd, f] = b.dataset.scale.split('|'); (p.scale[it] = p.scale[it] || {})[cd] = +f; redo(); }));
    host.querySelectorAll('[data-unscale]').forEach((b) => (b.onclick = () => { const [it, cd] = b.dataset.unscale.split('|'); if (p.scale[it]) delete p.scale[it][cd]; redo(); }));
    host.querySelectorAll('[data-dup]').forEach((b) => (b.onclick = () => { p.dup = b.dataset.dup; redo(); }));
    host.querySelectorAll('[data-pitem]').forEach((b) => (b.onclick = () => { S.prepItem = b.dataset.pitem; renderPrep(); }));
    if (!o) return;
    const extra = [];   // points added from the chart
    const tbl = host.querySelector('#prepTbl');
    const addRow = (r) => { if (o.rows.some((q) => q.wafer === r.wafer) || extra.some((q) => q.wafer === r.wafer)) return; extra.push(r); const tr = document.createElement('tr'); tr.innerHTML = `<td><input type="checkbox" data-px="${extra.length - 1}" checked></td><td class="mono">${esc(r.wafer)}</td>${c.groupCol ? `<td>${esc(r.group)}</td>` : ''}<td>${esc(r.cond)}</td><td class="mono">${f4(r.value)}</td><td class="muted">手動</td>`; tbl.appendChild(tr); };
    host.querySelector('[data-pexcl]').onclick = () => { let k = 0; tbl.querySelectorAll('[data-pk]:checked').forEach((x) => { p.excl.add(`${o.rows[+x.dataset.pk].wafer}|${cur}`); k++; }); tbl.querySelectorAll('[data-px]:checked').forEach((x) => { p.excl.add(`${extra[+x.dataset.px].wafer}|${cur}`); k++; }); if (!k) { App.toast('沒有勾選的點', 'err'); return; } App.toast(`已移除 ${k} 點（只影響 ${short(cur)}，其他 item 不變）`, 'ok'); redo(); };
    host.querySelector('[data-pall]').onclick = () => tbl.querySelectorAll('input[type=checkbox]').forEach((x) => (x.checked = true));
    host.querySelector('[data-pnone]').onclick = () => tbl.querySelectorAll('input[type=checkbox]').forEach((x) => (x.checked = false));
    host.querySelector('[data-prestore]').onclick = () => { [...p.excl].filter((k) => k.endsWith(`|${cur}`)).forEach((k) => p.excl.delete(k)); redo(); };
    // chart: wafer order on x, value on y (log for fold); flagged = red ring, excluded = grey cross, click / box-select adds to the list
    const rowsA = E.applyPrep(S.dsBase, c, prepEff(p), 'pre').rows.filter((r) => num(r[cur]) != null), ord = orderRows(rowsA);
    const flag = new Map(o.rows.map((r) => [r.wafer, r]));
    const pts = ord.map((r, i) => ({ i, w: r[c.waferCol], g: c.groupCol ? E.cat(r[c.groupCol]) : '全部', cd: E.cat(r[c.condCol]), v: r[cur] }));
    const data = [];
    for (const cd of [c.baseline, ...c.cips]) { const a0 = pts.filter((q) => q.cd === cd && !flag.has(q.w)), a = a0.length > 3000 ? sample(a0, 3000) : a0; if (a.length) data.push({ type: 'scatter', mode: 'markers', name: cd, x: a.map((q) => q.i), y: a.map((q) => q.v), text: a.map((q) => q.w), customdata: a.map((q) => [q.w, q.g, q.cd, q.v]), marker: { color: condColor(cd), size: 5, opacity: 0.55 }, hovertemplate: '%{text}<br>%{y}<extra>' + esc(cd) + '</extra>', meta: { cond: cd, role: 'pts' } }); }
    const fl = pts.filter((q) => flag.has(q.w) && !flag.get(q.w).excluded), ex = pts.filter((q) => flag.has(q.w) && flag.get(q.w).excluded);
    if (fl.length) data.push({ type: 'scatter', mode: 'markers', name: '極端值（待確認）', x: fl.map((q) => q.i), y: fl.map((q) => q.v), text: fl.map((q) => q.w), customdata: fl.map((q) => [q.w, q.g, q.cd, q.v]), marker: { color: 'rgba(0,0,0,0)', size: 11, line: { color: '#c2410c', width: 2 } }, hovertemplate: '%{text}<br>%{y}<extra>極端值</extra>' });
    if (ex.length) data.push({ type: 'scatter', mode: 'markers', name: '已移除', x: ex.map((q) => q.i), y: ex.map((q) => q.v), text: ex.map((q) => q.w), marker: { color: '#98a2b3', size: 8, symbol: 'x' }, hovertemplate: '%{text}<br>%{y}<extra>已移除</extra>' });
    const L = baseLayout(320); L.xaxis.title = { text: `wafer 順序（依 ${short(orderBy())}）`, font: { size: 10.5, color: '#667085' } }; L.yaxis.title = axTitle(cur, isLog(cur) ? '，log' : ''); if (isLog(cur)) L.yaxis.type = 'log';
    L.legend = { orientation: 'h', x: 0, y: 1.1, font: { size: 10.5 } }; L.dragmode = 'select'; L.xaxis.zeroline = false; delete L.height; L.autosize = true;
    const gd = host.querySelector('#prepPlot');
    Plotly.newPlot(gd, data, L, { ...CFG, displayModeBar: true, modeBarButtonsToRemove: ['zoom2d', 'autoScale2d', 'toImage'] });
    const toRow = (q) => (q.customdata ? { wafer: q.customdata[0], group: q.customdata[1], cond: q.customdata[2], value: q.customdata[3], z: null } : null);
    gd.on('plotly_click', (ev) => { const r = toRow(ev.points[0]); if (r) addRow(r); });
    gd.on('plotly_selected', (ev) => { if (!ev) return; let k = 0; ev.points.forEach((q) => { const r = toRow(q); if (r && !flag.has(r.wafer)) { addRow(r); k++; } }); if (k) App.toast(`已加入 ${k} 點到清單，勾選後按「移除勾選的點」`, 'ok'); });
  }
  function validMsg() {
    const c = S.cfg;
    if (!c) return '尚未匯入資料';
    if (!c.waferCol) return '請選擇 Wafer ID 欄位';
    if (!c.condCol) return '請選擇 Condition 欄位';
    if (!c.baseline) return '請選擇 Baseline';
    if (!c.cips.length) return '請至少勾選一個 CIP 條件';
    if (!c.items.some((i) => i.on)) return '請至少勾選一個量測 item';
    return '';
  }
  async function generate() {
    const m = validMsg(); if (m) { App.toast(m, 'err'); renderSetup(); showTab('setup'); return; }
    const t0 = performance.now();
    if (!hasKind(S.mode)) S.mode = E.KINDS.find(hasKind) || 'wat';
    visInit();
    applyPrep();
    S.res = E.compute(S.ds, S.cfg, S.grain === 'wafer' ? S.siteDs : []);
    S.dirty = { report: true, trend: true, corr: true, qt: true };
    S.corr.y = null; S.hl = { wat: 0, inline: 0 }; S.hlf = { lv: 'all', group: '' }; S.rowf = { abn: false, layers: [] };
    closeAllWins();
    ['report', 'trend', 'corr', 'quant'].forEach((t) => (document.querySelector(`#tabs button[data-tab=${t}]`).disabled = false));
    ['btnHtml', 'btnPpt', 'btnPptStack', 'btnPrint', 'btnCopy'].forEach((b) => ($(b).disabled = false));
    renderMods(); renderLegend(); renderSetup();
    if ($('busy').classList.contains('prog')) await progress('draw', null, S._file);
    showTab(current === 'setup' ? 'report' : current);
    App.toast(`戰報完成：${S.res.items.length} 個 item × ${S.res.groups.length} 組（${((performance.now() - t0) / 1000).toFixed(1)} s）`, 'ok');
  }

  // ================================================================ legend bar (thresholds per module)
  const hasMetric = (m) => S.cfg.items.some((i) => i.on && i.kind === 'wat' && i.metric === m);
  function renderLegend() {
    const c = S.cfg, th = E.thresholds();
    const inp = (id) => `<input id="${id}" data-th="${id}" value="${th[id]}">`;
    const rows = S.mode === 'wat'
      ? `<span class="kset">｜ K <span class="pill green">綠</span> ≤ ${inp('kG')} σ <span class="pill orange">橘</span> > ${inp('kO')} σ</span>
         ${hasMetric('fold') ? `<span class="kset">｜ LK 倍數 <span class="pill green">綠</span> ≤ ×${inp('fG')} <span class="pill orange">橘</span> > ×${inp('fO')}</span>` : ''}
         `
      : S.mode === 'inline' ? `<span class="kset">｜ K <span class="pill green">綠</span> ≤ ${inp('kG')} σ <span class="pill orange">橘</span> > ${inp('kO')} σ</span>
         <span class="kset">｜ 變異 σ 倍數 <span class="pill green">綠</span> ≤ ×${inp('sG')} <span class="pill orange">橘</span> > ×${inp('sO')}</span>`
      : `<span class="kset">｜ K <span class="pill green">綠</span> ≤ ${inp('kG')} σ <span class="pill orange">橘</span> > ${inp('kO')} σ</span><span class="muted">｜ yield 以 wafer 為單位，低於 BSL 為壞</span>`;
    if (!S.vis) visInit();
    // condition chips in layer order (left = top layer); drag to reorder, click the dot to recolour, click a chart legend to highlight
    const chip = (p) => `<span class="cchip ${S.vis.hi.has(p) ? 'hi' : ''}" draggable="true" data-cond="${esc(p)}" title="拖曳改圖層順序（越左越上層）；點色點換顏色"><i class="dot" data-conddot="${esc(p)}" style="background:${condColor(p)}"></i>${p === c.baseline ? 'BSL' : 'CIP'}（${esc(p)}）</span>`;
    $('legendBar').innerHTML = `<b style="color:var(--ink)">Condition：</b><span class="cchips" id="cchips">${S.vis.order.map(chip).join('')}</span>
      ${rows}
      <label class="kbsw" title="開：建議檢查加入知識庫的檢查項目與物理機制；關：只列資料能互相對照的 item 與機台"><input type="checkbox" id="kbOn" ${S.kbOn ? 'checked' : ''}> 知識庫建議</label>`;
    const upd = () => {
      const t = { ...th };
      $('legendBar').querySelectorAll('[data-th]').forEach((x) => (t[x.dataset.th] = App.toNumber(x.value)));
      const bad = [['kG', 'kO'], ['fG', 'fO'], ['rG', 'rO'], ['sG', 'sO']].some(([g, o]) => t[g] == null || t[o] == null || t[g] < 0 || t[o] < t[g]);
      if (bad || t.fG < 1 || t.sG < 1) { App.toast('門檻需滿足 0 ≤ 綠 ≤ 橘（倍數類需 ≥ 1）', 'err'); return; }
      App.store.set('rpt-th', t); generate();
    };
    $('legendBar').querySelectorAll('[data-th]').forEach((x) => x.addEventListener('change', upd));
    const kb = $('kbOn'); if (kb) kb.onchange = () => { S.kbOn = kb.checked; App.store.set('rpt-kb-on', S.kbOn); if (S.res) { S.dirty.report = true; renderReport(); } };
    bindCondChips();
  }
  // ---- v3.4 condition chips: HTML5 drag-and-drop reorder (applies on drop), colour popover (swatches / hex / native picker)
  const SWATCH = ['#1f3fbf', '#e8590c', '#0f9d8a', '#b5179e', '#6741d9', '#c00000', '#2e7d32', '#b8860b', '#0077b6', '#7b8694', '#000000'];
  function bindCondChips() {
    const host = $('cchips'); if (!host) return;
    let drag = null;
    host.querySelectorAll('.cchip').forEach((el) => {
      el.addEventListener('dragstart', (e) => { drag = el.dataset.cond; el.classList.add('drag'); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', drag); } catch (x) {} });
      el.addEventListener('dragend', () => { el.classList.remove('drag'); host.querySelectorAll('.cchip').forEach((x) => x.classList.remove('over')); });
      el.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (el.dataset.cond !== drag) el.classList.add('over'); });
      el.addEventListener('dragleave', () => el.classList.remove('over'));
      el.addEventListener('drop', (e) => { e.preventDefault(); const to = el.dataset.cond; if (!drag || drag === to) return; const o = S.vis.order.filter((x) => x !== drag); o.splice(o.indexOf(to), 0, drag); S.vis.order = o; visSave(); renderLegend(); applyVis(); });
      el.querySelector('.dot').addEventListener('click', (e) => { e.stopPropagation(); openColorPop(el.dataset.cond, el); });
    });
  }
  function openColorPop(cond, anchor) {
    document.querySelectorAll('.cpop').forEach((x) => x.remove());
    const pop = document.createElement('div'); pop.className = 'cpop';
    const cur = condColor(cond);
    pop.innerHTML = `<div class="cp-h">${esc(cond)}</div><div class="cp-sw">${SWATCH.map((h) => `<span class="sw ${h === cur ? 'on' : ''}" data-h="${h}" style="background:${h}"></span>`).join('')}</div>
      <div class="cp-row"><input class="cp-hex" value="${esc(cur)}" maxlength="7" spellcheck="false"><label class="btn sm">自訂…<input type="color" class="cp-pick" value="${esc(cur)}"></label><button class="btn sm primary" data-apply disabled>套用</button><button class="btn sm" data-reset>預設</button></div>`;
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect(); pop.style.left = `${Math.min(innerWidth - 300, r.left)}px`; pop.style.top = `${r.bottom + 6 + scrollY}px`;
    const set = (h, close) => { if (!/^#[0-9a-f]{6}$/i.test(h)) return; S.vis.colors[cond] = h.toLowerCase(); visSave(); applyVis(); pop.querySelectorAll('.sw').forEach((x) => x.classList.toggle('on', x.dataset.h === h.toLowerCase())); pop.querySelector('.cp-hex').value = h.toLowerCase(); pop.querySelector('.cp-pick').value = h.toLowerCase(); if (close) pop.remove(); };
    pop.querySelectorAll('.sw').forEach((x) => (x.onclick = () => set(x.dataset.h, true)));
    pop.querySelector('.cp-hex').addEventListener('change', (e) => set(e.target.value.trim().startsWith('#') ? e.target.value.trim() : '#' + e.target.value.trim(), false));
    // v3.12: dragging the native picker only previews on the chip + hex field (one DOM write); charts redraw once, when the picker closes (change) or 套用 is pressed
    const preview = (h) => { if (!/^#[0-9a-f]{6}$/i.test(h)) return; pop.querySelector('.cp-hex').value = h.toLowerCase(); const dot = anchor.closest('.cchip')?.querySelector('.dot') || anchor; dot.style.background = h; pop.querySelector('[data-apply]').disabled = false; };
    pop.querySelector('.cp-pick').addEventListener('input', (e) => preview(e.target.value));
    pop.querySelector('.cp-pick').addEventListener('change', (e) => set(e.target.value, false));
    pop.querySelector('[data-apply]').onclick = () => set(pop.querySelector('.cp-hex').value.trim(), true);
    pop.querySelector('[data-reset]').onclick = () => { delete S.vis.colors[cond]; visSave(); applyVis(); pop.remove(); };
    setTimeout(() => document.addEventListener('mousedown', function h(e) { if (!pop.contains(e.target)) { pop.remove(); document.removeEventListener('mousedown', h); } }), 0);
  }

  // ================================================================ setup
  function metricTag(it) {
    if (it.metric === 'fold') return '<span class="tag metric" title="以 median 倍數判斷，trend 用 log 軸">倍數 ×</span>';
    if (it.metric === 'rate') return `<span class="tag metric" title="讀值等於固定值才算正常；判斷異常比例">固定值 ${f4(it.target)}</span>`;
    return '';
  }
  const uniqN = (col) => new Set(S.ds.rows.map((r) => r[col]).filter((v) => v != null)).size;
  const groupCands = () => S.ds.columns.filter((x) => x.type === 'text' && x.name !== S.cfg.waferCol && x.name !== S.cfg.lotCol && x.name !== S.cfg.condCol && (() => { const u = uniqN(x.name); return u >= 2 && u <= 60; })()).map((x) => x.name);
  const condCands = () => S.ds.columns.filter((x) => x.type === 'text' && x.name !== S.cfg.waferCol && (() => { const u = uniqN(x.name); return u >= 2 && u <= 20; })()).map((x) => x.name);
  function renderSetup() {
    const host = $('setup');
    if (!S.ds) {
      host.innerHTML = `<div class="drop" id="drop"><b>拖放 Excel／CSV 到這裡，或點一下選擇檔案</b>by wafer 或 by site 都可以；資料只在這台電腦處理。</div>
`;
      const d = $('drop');
      d.addEventListener('click', () => $('file').click());
      ['dragenter', 'dragover'].forEach((ev) => d.addEventListener(ev, (e) => { e.preventDefault(); d.classList.add('over'); }));
      ['dragleave', 'drop'].forEach((ev) => d.addEventListener(ev, (e) => { e.preventDefault(); d.classList.remove('over'); }));
      d.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) loadFile(f); });
      return;
    }
    const c = S.cfg, ds = S.ds;
    const text = ds.columns.filter((x) => x.type === 'text').map((x) => x.name);
    const dates = ds.columns.filter((x) => x.type === 'datetime').map((x) => x.name);
    const opt = (list, cur, blank) => (blank ? `<option value="">${blank}</option>` : '') + list.map((n) => `<option ${n === cur ? 'selected' : ''}>${esc(n)}</option>`).join('');
    const condVals = c.condCol ? Object.keys(c.condCounts || {}) : [];
    const wat = c.items.filter((i) => i.kind === 'wat'), inl = c.items.filter((i) => i.kind === 'inline'), yld = c.items.filter((i) => i.kind === 'yield');
    const catOpts = (cur) => ['wat', 'inline', 'yield'].map((k) => `<optgroup label="${{ wat: 'WAT 電性', inline: 'Inline 量測', yield: 'Yield／CP' }[k]}">${RU.CATS.filter((x) => x.kind === k).map((x) => `<option value="${x.id}" ${x.id === cur ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</optgroup>`).join('');
    itemSel.forEach((n) => { if (!c.items.some((i) => i.name === n)) itemSel.delete(n); });
    const card = (it) => {
      const L = RU.layer(it.name);
      return `<div class="icard ${it.on ? '' : 'off'} ${it.conf < 0.7 ? 'low' : ''} ${itemSel.has(it.name) ? 'sel' : ''}" data-it="${esc(it.name)}" draggable="true" title="點一下勾選／取消；Ctrl＋點選取多張；拖曳到其他群組可改類別">
        <div class="t"><input type="checkbox" data-on ${it.on ? 'checked' : ''}>${esc(short(it.name))}${L ? `<span class="tag layer">${L}</span>` : ''}${metricTag(it)}${it.linked ? `<span class="tag lnk" title="${esc(it.linked)}">連結</span>` : ''}${it.conf < 0.7 ? '<span class="tag warn">請確認類別</span>' : ''}</div>
        <div class="u">${esc(unit(it.name) || '（無單位）')} · N ${it.n.toLocaleString()}</div>
        <select data-cat>${catOpts(it.cat)}</select></div>`;
    };
    const KIND_LAB = { wat: 'WAT', inline: 'Inline', yield: 'Yield／CP' };
    const group = (kind, list, empty) => `<div class="igroup" data-kind="${kind}"><div class="lab">${KIND_LAB[kind]}<span class="muted small">${list.length} 項${list.length ? `，已勾選 ${list.filter((i) => i.on).length}` : ''}</span></div>
        <div class="items-grid" data-kind="${kind}">${list.map(card).join('') || `<div class="empty">${empty}</div>`}</div></div>`;
    const vm = validMsg();
    const nSite = S.siteDs.reduce((a, d) => a + d.rows.length, 0);
    host.innerHTML = `<div class="setup-grid">
      <div class="sec"><h3><em>1</em>資料來源</h3>
        <div class="frow"><label>檔案</label><div>${esc(S.file)}</div></div>
        ${S.links.length ? `<div class="frow"><label>連結檔</label><div class="links">${S.links.map((l) => `<div class="lnkrow"><b>${esc(l.label)}</b> <span class="muted small">${l.rows.toLocaleString()} 列 · wafer 欄「${esc(l.waferCol)}」${l.pivoted ? ' · 長表已轉寬表' : l.collapsed ? ' · 已壓成每片一列' : ''}</span><br>
            <span class="${l.rate < 0.5 ? 'warn' : ''}">配對 ${l.matched} / ${l.mainWafers} 片（${Math.round(l.rate * 100)}%）</span>${l.extra ? `，連結檔另有 ${l.extra} 片不在主檔` : ''} · 新增 ${l.columns.length} 欄：<span class="muted small">${l.columns.slice(0, 8).map(esc).join('、')}${l.columns.length > 8 ? '…' : ''}</span>
            <a href="#" data-unlink="${esc(l.label)}" class="small">移除</a></div>`).join('')}</div></div>` : ''}
        <div class="frow"><label></label><div><button class="btn sm" data-link2>＋ 連結另一個檔案</button></div></div>
        <div class="frow"><label>工作表</label><select id="sSheet">${opt(S.src.sheetNames, S.src.sheet)}</select></div>
        ${S.src.remote && S.src.remote.picked ? `<div class="frow"><label>載入欄位</label><div>${S.src.remote.picked.chosen.toLocaleString()} / ${S.src.remote.picked.total.toLocaleString()} 欄 <button class="btn sm" id="sRepick" title="這張表很大，只載入了勾選的欄位；可重新選擇（會再讀一次檔案）">重新選擇欄位</button></div></div>` : ''}
        <div class="frow"><label>資料粒度</label><div><span class="seg"><button data-grain="wafer" class="${S.grain === 'wafer' ? 'on' : ''}">by Wafer mean（每片一列）</button><button data-grain="site" class="${S.grain === 'site' ? 'on' : ''}" ${S.siteLevel ? '' : 'disabled title="資料已經是每片一列"'}>by Site value</button></span></div></div>
        <h3 style="margin-top:18px"><em>3</em>欄位</h3>
        <div class="frow"><label>Wafer ID *</label><select id="sWafer">${opt(text, c.waferCol)}</select></div>
        <div class="frow"><label>日期</label><select id="sDate">${opt(dates, c.dateCol, '（無）')}</select></div>
        <div class="frow"><label>分組欄</label><select id="sGroup">${opt(groupCands(), c.groupCol, '（不分組）')}</select></div>
        ${(() => { const cand = E.toolCandidates(S.ds, c); if (!cand.length) return ''; const on = new Set(Array.isArray(c.toolCols) ? c.toolCols : cand.filter((x) => x.auto === 'tool').map((x) => x.name));
          return `<div class="frow"><label title="勾選的欄位才會進機台分析與建議檢查的機台列；Part／Lot／備註這類欄預設不勾">機台欄</label><div class="toolcols">${cand.map((x) => `<label class="tc ${on.has(x.name) ? 'on' : ''}"><input type="checkbox" data-tool="${esc(x.name)}" ${on.has(x.name) ? 'checked' : ''}> ${esc(x.name)} <span class="muted small">${x.levels}</span>${x.auto === 'tool' ? '<span class="tag">自動</span>' : ''}</label>`).join('')}</div></div>`; })()}

      </div>
      <div class="sec"><h3><em>2</em>比較條件</h3>
        <div class="frow"><label>Condition 欄 *</label><select id="sCond">${opt(text, c.condCol, '（請選擇）')}</select></div>
        <div class="frow"><label>Baseline（BSL）*</label><select id="sBase">${opt(condVals, c.baseline)}</select></div>
        <div class="frow"><label>CIP 條件 *</label><div class="cips">${condVals.filter((v) => v !== c.baseline).map((v) => `<label><input type="checkbox" data-cip="${esc(v)}" ${c.cips.includes(v) ? 'checked' : ''}>${esc(v)} <span class="muted small">(${c.condCounts[v]})</span></label>`).join('') || '<span class="muted">—</span>'}</div></div>

      </div></div>
      <div class="sec items-sec" id="itemsSec" style="margin-top:20px"><h3><em>4</em>量測項目</h3>
        <div class="items-bar"><a href="#" data-all="1">全選</a><a href="#" data-all="0">全不選</a>
          <input type="text" id="sFilter" placeholder="篩選欄名…" style="width:180px">
          <span class="muted small">WAT ${wat.length} · Inline ${inl.length}${yld.length ? ` · Yield ${yld.length}` : ''}</span>
          <span class="muted small ux">點卡片勾選／取消 · 空白處拖曳框選 · 拖曳卡片到其他群組改類別</span></div>
        ${group('wat', wat, '沒有偵測到 WAT item — 可把卡片拖到這裡')}
        ${group('inline', inl, '沒有 inline 欄位 — 可把卡片拖到這裡')}
        ${group('yield', yld, '沒有 yield／bin 欄位 — 可把卡片拖到這裡')}
        <div class="bulk" id="iBulk" hidden><b></b><button class="btn" data-bulk="on">勾選</button><button class="btn" data-bulk="off">取消勾選</button><i class="sep"></i><span>移到</span>${['wat', 'inline', 'yield'].map((k) => `<button class="btn" data-move="${k}">${KIND_LAB[k]}</button>`).join('')}<i class="sep"></i><button class="btn" data-bulk="clear">取消選取</button></div>
        <div class="marquee" id="iMarq" hidden></div>
      </div>
      <div class="go"><button class="btn primary" id="sGo">產生戰報 →</button><span class="${vm ? '' : 'muted'} small" style="color:${vm ? 'var(--o)' : ''}">${esc(vm || '設定完成')}</span></div>`;
    $('sSheet').onchange = (e) => loadFile(S._file, e.target.value);
    if ($('sRepick')) $('sRepick').onclick = () => App.remote.repick();
    host.querySelectorAll('[data-unlink]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); unlink(a.dataset.unlink); }));
    const lb = host.querySelector('[data-link2]'); if (lb) lb.onclick = () => $('file2').click();
    host.querySelectorAll('[data-grain]').forEach((b) => (b.onclick = () => { S.grain = b.dataset.grain; applyGrain(); renderSetup(); }));
    $('sWafer').onchange = (e) => { c.waferCol = e.target.value; S.siteLevel = !!S.dsSite || E.dupRatio(S.dsRaw, c.waferCol) > 1.5; applyGrain(); renderSetup(); };
    $('sDate').onchange = (e) => { c.dateCol = e.target.value || null; };
    host.querySelectorAll('[data-tool]').forEach((x) => (x.onchange = () => { const cand = E.toolCandidates(S.ds, c); const cur = new Set(Array.isArray(c.toolCols) ? c.toolCols : cand.filter((q) => q.auto === 'tool').map((q) => q.name)); if (x.checked) cur.add(x.dataset.tool); else cur.delete(x.dataset.tool); c.toolCols = [...cur]; renderSetup(); }));
    $('sGroup').onchange = (e) => { c.groupCol = e.target.value || ''; };
    $('sCond').onchange = (e) => { c.condCol = e.target.value || null; E.setCond(c, S.ds); renderSetup(); };
    $('sBase').onchange = (e) => { c.baseline = e.target.value; c.cips = Object.keys(c.condCounts).filter((v) => v !== c.baseline); renderSetup(); };
    host.querySelectorAll('[data-cip]').forEach((x) => (x.onchange = () => {
      const v = x.dataset.cip; c.cips = x.checked ? [...new Set([...c.cips, v])] : c.cips.filter((y) => y !== v);
      c.cips.sort((a, b) => Object.keys(c.condCounts).indexOf(a) - Object.keys(c.condCounts).indexOf(b));
    }));
    host.querySelectorAll('[data-all]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); c.items.forEach((i) => (i.on = a.dataset.all === '1')); renderSetup(); }));
    $('sFilter').oninput = (e) => {
      const q = e.target.value.toLowerCase();
      host.querySelectorAll('.icard').forEach((el) => (el.style.display = !q || el.dataset.it.toLowerCase().includes(q) ? '' : 'none'));
    };
    bindItemCards(host, c);
    $('sGo').onclick = generate;
  }
  // ---- v3.14 item cards: whole-card click toggles, Ctrl／Shift＋click and rubber-band (marquee) select, bulk bar, drag cards (incl. the selection) onto another group to re-classify
  const itemSel = new Set();
  let itemAnchor = null;
  function bindItemCards(host, c) {
    const sec = host.querySelector('#itemsSec'), bulk = host.querySelector('#iBulk'), marq = host.querySelector('#iMarq');
    const byName = (n) => c.items.find((i) => i.name === n);
    const cards = () => [...sec.querySelectorAll('.icard')];
    const visible = (el) => el.style.display !== 'none';
    const setOn = (it, el, on) => { it.on = on; el.classList.toggle('off', !on); el.querySelector('[data-on]').checked = on; refreshCounts(); };
    const refreshCounts = () => sec.querySelectorAll('.igroup').forEach((g) => { const its = c.items.filter((i) => i.kind === g.dataset.kind); const s = g.querySelector('.lab .muted'); if (s) s.textContent = `${its.length} 項${its.length ? `，已勾選 ${its.filter((i) => i.on).length}` : ''}`; });
    const paint = () => { cards().forEach((el) => el.classList.toggle('sel', itemSel.has(el.dataset.it))); bulk.hidden = !itemSel.size; bulk.querySelector('b').textContent = `已選 ${itemSel.size} 項`; };
    const select = (names, mode) => { if (mode === 'set') itemSel.clear(); names.forEach((n) => (mode === 'toggle' && itemSel.has(n) ? itemSel.delete(n) : itemSel.add(n))); paint(); };
    const moveTo = (names, kind) => {
      let n = 0;
      names.forEach((nm) => { const it = byName(nm); if (!it || it.kind === kind) return; const k = RU.classify(it.name, kind); it.cat = k.cat; it.conf = k.conf; it.userCat = true; E.itemSetup(it, S.ds.rows); n++; });   // keep the classifier's confidence so a weak match still shows「請確認類別」
      if (n) { App.toast(`${n} 個 item 移到 ${{ wat: 'WAT', inline: 'Inline', yield: 'Yield' }[kind]}，類別已重新判斷，可再用下拉調整`); renderSetup(); }
    };
    cards().forEach((el) => {
      const it = byName(el.dataset.it);
      el.querySelector('[data-on]').onchange = (e) => setOn(it, el, e.target.checked);
      el.querySelector('[data-cat]').onchange = (e) => { it.cat = e.target.value; it.conf = 1; it.userCat = true; E.itemSetup(it, S.ds.rows); renderSetup(); };
      el.addEventListener('click', (e) => {
        if (e.target.closest('input, select, option, a, button')) return;
        if (e.ctrlKey || e.metaKey) { select([it.name], 'toggle'); itemAnchor = it.name; return; }
        if (e.shiftKey && itemAnchor) {
          const vis = cards().filter(visible).map((x) => x.dataset.it), a = vis.indexOf(itemAnchor), b = vis.indexOf(it.name);
          if (a >= 0 && b >= 0) { select(vis.slice(Math.min(a, b), Math.max(a, b) + 1), 'add'); return; }
        }
        itemAnchor = it.name;
        if (itemSel.size > 1 && itemSel.has(it.name)) { const on = !it.on; itemSel.forEach((n) => { const x = byName(n), xe = sec.querySelector(`.icard[data-it="${CSS.escape(n)}"]`); if (x && xe) setOn(x, xe, on); }); return; }
        setOn(it, el, !it.on);
      });
      // drag: the card alone, or the whole selection when the card is part of it
      el.addEventListener('dragstart', (e) => {
        if (e.target.closest('input, select')) { e.preventDefault(); return; }
        const names = itemSel.has(it.name) ? [...itemSel] : [it.name];
        dragItems = names; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', names.join('\n')); } catch (x) {}
        names.forEach((n) => sec.querySelector(`.icard[data-it="${CSS.escape(n)}"]`)?.classList.add('drag'));
        if (names.length > 1) { const ghost = document.createElement('div'); ghost.className = 'dghost'; ghost.textContent = `${names.length} 個 item`; document.body.appendChild(ghost); e.dataTransfer.setDragImage(ghost, 20, 14); setTimeout(() => ghost.remove(), 0); }
      });
      el.addEventListener('dragend', () => { dragItems = null; cards().forEach((x) => x.classList.remove('drag')); sec.querySelectorAll('.igroup.over').forEach((g) => g.classList.remove('over')); });
    });
    sec.querySelectorAll('.igroup').forEach((g) => {
      g.addEventListener('dragover', (e) => { if (!dragItems) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; g.classList.add('over'); });
      g.addEventListener('dragleave', (e) => { if (!g.contains(e.relatedTarget)) g.classList.remove('over'); });
      g.addEventListener('drop', (e) => { if (!dragItems) return; e.preventDefault(); const names = dragItems; dragItems = null; g.classList.remove('over'); moveTo(names, g.dataset.kind); });
    });
    // rubber-band selection on empty space (pointer events; HTML5 drag handles the cards themselves)
    sec.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.icard, input, select, a, button, .bulk, h3')) return;
      const x0 = e.clientX, y0 = e.clientY, keep = e.ctrlKey || e.metaKey || e.shiftKey, base = keep ? new Set(itemSel) : new Set();
      let live = false;
      const rects = cards().filter(visible).map((el) => ({ el, r: el.getBoundingClientRect() }));
      const move = (ev) => {
        const dx = ev.clientX - x0, dy = ev.clientY - y0;
        if (!live) { if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return; live = true; marq.hidden = false; document.body.classList.add('marquee-on'); }
        const L = Math.min(x0, ev.clientX), T = Math.min(y0, ev.clientY), W = Math.abs(dx), H = Math.abs(dy);
        Object.assign(marq.style, { left: `${L}px`, top: `${T}px`, width: `${W}px`, height: `${H}px` });
        itemSel.clear(); base.forEach((n) => itemSel.add(n));
        rects.forEach(({ el, r }) => { if (r.left < L + W && r.right > L && r.top < T + H && r.bottom > T) itemSel.add(el.dataset.it); });
        paint();
      };
      const up = () => {
        document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
        marq.hidden = true; document.body.classList.remove('marquee-on');
        if (!live && !keep) select([], 'set');   // plain click on empty space clears the selection
      };
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
    });
    bulk.querySelectorAll('[data-bulk]').forEach((b) => (b.onclick = () => {
      const k = b.dataset.bulk;
      if (k === 'clear') { select([], 'set'); return; }
      itemSel.forEach((n) => { const it = byName(n), el = sec.querySelector(`.icard[data-it="${CSS.escape(n)}"]`); if (it && el) setOn(it, el, k === 'on'); });
    }));
    bulk.querySelectorAll('[data-move]').forEach((b) => (b.onclick = () => moveTo([...itemSel], b.dataset.move)));
    paint();
  }
  let dragItems = null;

  // ================================================================ light tables
  function cellTip(it, p, x) {
    if (x.level === 'na') return x.reason;
    const n = `N ${x.n} / BSL ${x.bn}${x.low ? '（CIP 少於 5 片）' : ''}`;
    if (x.metric === 'fold') return `${p} median ${f4(x.median)} vs BSL ${f4(x.bmedian)}　${n}`;
    if (x.metric === 'rate') return `${p} ${x.failC ? `${x.failC} 片 ≠ ${f4(it.target)}` : `全部 = ${f4(it.target)}`}（BSL ${x.failB ? `${x.failB} 片 ≠` : '全部 ='} ${f4(it.target)}）　${n}`;
    return `${p} mean ${f4(x.mean)} vs BSL ${f4(x.bmean)}　${n}`;
  }
  /** ---- adaptive density of the overview table ----
   *  normal : one number per cell, 76 px cells
   *  compact: 11 px font, 56 px cells
   *  heat   : 40 px cells; green cells show colour only, abnormal cells show a short number (σ / × / %pt in the category row)
   *  'auto' picks the densest tier needed so that the table stays beside the HL pane (≈ 46% of the report width) */
  const CELLW = { normal: 78, compact: 58, heat: 42 };
  function pickDensity(kind) {
    if (S.dens !== 'auto') return S.dens;
    const ncol = S.res.groups.length * S.cfg.cips.length, nrow = S.res.items.filter((i) => i.kind === kind).length;
    const avail = Math.max(420, ($('report')?.clientWidth || innerWidth - 80) * 0.46 - 120);
    for (const t of ['normal', 'compact']) if (ncol * CELLW[t] <= avail && nrow <= (t === 'normal' ? 14 : 28)) return t;
    return 'heat';
  }
  // v3.16 row order of the light table: by category (Rs, Rc, LK…) or by BEOL metal layer (M10: Con_M10, Rc_V9, SPA_M10, LK_M10…) — one switch, remembered
  S.sortBy = App.store.get('rpt-sortby', 'cat') === 'layer' ? 'layer' : 'cat';
  /** the layer an item is filed under: metal layer in by-layer mode (V10 → M11), the raw token (V10) otherwise */
  const lkey = (name) => (S.sortBy === 'layer' ? RU.metalLayer(name) : RU.layer(name));
  const layerCmp = (a, b) => { const ta = /^TM/.test(a) ? 1 : 0, tb = /^TM/.test(b) ? 1 : 0; return ta - tb || E.natCmp(a, b); };   // M1…M15, then TM
  const layersOf = (kind) => [...new Set(S.res.items.filter((i) => i.kind === kind).map((i) => lkey(i.name)).filter(Boolean))].sort(layerCmp);
  /** rows of a light table in display order → [{ id, label, note, its }] (shared by the page and the PPT) */
  function rowGroups(items, view) {
    const sorted = [...items].sort((a, b) => (/^other/.test(a.cat) ? 1 : 0) - (/^other/.test(b.cat) ? 1 : 0));
    const out = new Map();
    if (S.sortBy === 'layer') {
      const catRank = new Map(); sorted.forEach((it) => { if (!catRank.has(it.cat)) catRank.set(it.cat, catRank.size); });
      const keys = [...new Set(sorted.map((it) => RU.metalLayer(it.name)))].sort((a, b) => (!a ? 1 : 0) - (!b ? 1 : 0) || layerCmp(a, b));
      for (const k of keys) out.set(`L:${k}`, { id: `L:${k}`, label: k ? `${k} layer` : '未分層（欄名沒有層別）', note: '', its: [] });
      for (const it of sorted) out.get(`L:${RU.metalLayer(it.name)}`).its.push(it);
      for (const g of out.values()) g.its.sort((a, b) => catRank.get(a.cat) - catRank.get(b.cat) || E.natCmp(short(a.name), short(b.name)));
    } else {
      for (const it of sorted) {
        if (!out.has(it.cat)) { const m = it.metric; out.set(it.cat, { id: it.cat, label: RU.byId(it.cat).label, note: view === 'var' ? '×' : m === 'fold' ? '×（median 倍數）' : m === 'rate' ? `固定值 ${f4(it.target)}` : 'σ', its: [] }); }
        out.get(it.cat).its.push(it);
      }
    }
    return [...out.values()].filter((g) => g.its.length);
  }
  const rowAbn = (it, view) => S.res.groups.some((g) => S.cfg.cips.some((p) => { const x = S.res.cells[it.name][g][p]; return isAbnL(view === 'var' ? x.varLevel : x.level); }));
  /** short number for heat cells: "+2.6", "×8.9", "+13" */
  const heatTxt = (x) => (x.level === 'na' ? '' : x.metric === 'fold' ? `×${x.fold < 10 ? x.fold.toFixed(1) : Math.round(x.fold)}` : x.metric === 'rate' ? `${x.diff >= 0 ? '+' : '−'}${Math.abs(x.diff).toFixed(Math.abs(x.diff) < 10 ? 1 : 0)}` : `${x.k >= 0 ? '+' : '−'}${Math.abs(x.k).toFixed(1)}`);
  /** light table: view 'mean' = shift number only; 'var' = W2W / WIW σ ratio */
  function lightTable(kind, view = 'mean', dens = 'normal') {
    const r = S.res, c = S.cfg;
    let items = r.items.filter((i) => i.kind === kind);
    if (!items.length) return '';
    if (S.rowf.abn) items = items.filter((it) => rowAbn(it, view));
    if (S.rowf.layers.length) items = items.filter((it) => S.rowf.layers.includes(lkey(it.name)));
    const multi = c.cips.length > 1, heat = dens === 'heat';
    const kl = { wat: 'WAT item', inline: 'Inline item', yield: 'Yield item' }[kind] || 'item';
    const head = c.groupCol
      ? `<tr><th>${kl}<span class="sub">${esc(c.groupCol)} →</span></th>${r.groups.map((g) => c.cips.map((p) => `<th>${esc(g)}${multi ? `<span class="sub">${esc(p)}</span>` : ''}</th>`).join('')).join('')}</tr>`
      : `<tr><th>${kl}<span class="sub">不分組</span></th>${c.cips.map((p) => `<th>${esc(p)}<span class="sub">vs ${esc(c.baseline)}</span></th>`).join('')}</tr>`;
    const ncol = 1 + r.groups.length * c.cips.length;
    const colAbn = {}; r.groups.forEach((g) => c.cips.forEach((p) => (colAbn[`${g}|${p}`] = { y: 0, o: 0 })));
    let body = '';
    for (const { id: cat, label: glabel, note: unitNote, its } of rowGroups(items, view)) {
      const open = !S.collapsed.has(`${kind}|${cat}`);
      const nAbn = its.filter((it) => rowAbn(it, view)).length;
      body += `<tr class="cat ${open ? '' : 'closed'}" data-cat="${esc(`${kind}|${cat}`)}" title="點一下收合／展開"><td colspan="${ncol}"><i class="tri">${open ? '▾' : '▸'}</i>${esc(glabel)}<span>　${esc(unitNote)}</span>${!open ? `<span class="muted">　${its.length} 個 item${nAbn ? `，<b class="o">${nAbn} 個異常</b>` : ''}</span>` : ''}</td></tr>`;
      if (!open) {
        for (const it of its) for (const g of r.groups) for (const p of c.cips) { const x = r.cells[it.name][g][p], l = view === 'var' ? x.varLevel : x.level; if (l === 'orange') colAbn[`${g}|${p}`].o++; else if (l === 'yellow') colAbn[`${g}|${p}`].y++; }
        continue;
      }
      for (const it of its) {
        body += `<tr><td class="item" title="${esc(it.name)}">${esc(short(it.name))}</td>`;
        for (const g of r.groups) for (const p of c.cips) {
          const x = r.cells[it.name][g][p], l = view === 'var' ? x.varLevel : x.level;
          if (l === 'orange') colAbn[`${g}|${p}`].o++; else if (l === 'yellow') colAbn[`${g}|${p}`].y++;
          const at = `data-item="${esc(it.name)}" data-group="${esc(g)}" data-cip="${esc(p)}"`;
          if (view === 'var') {
            const part = (lab, v, lv) => (v == null ? '' : `<span class="vv ${lv}">${heat ? '' : `${lab} `}×${v.toFixed(heat ? 1 : 2)}</span>`);
            const b = heat ? (isAbnL(l) ? part('', Math.max(x.sdRatio || 0, x.wiwRatio || 0), l) : '') : part('W2W', x.sdRatio, x.sdLevel) + part('WIW', x.wiwRatio, x.wiwLevel);
            body += `<td class="lc var ${l}" ${at} title="${esc(`W2W ×${x.sdRatio?.toFixed(1) ?? '—'}　WIW ×${x.wiwRatio?.toFixed(1) ?? '—'}（CIP ÷ BSL）`)}">${b || (heat ? '' : '—')}</td>`;
          } else body += `<td class="lc ${l}" ${at} title="${esc(`${shiftTxt(x)}　${cellTip(it, p, x)}`)}">${heat ? (isAbnL(l) || l === 'na' ? esc(heatTxt(x)) : '') : esc(shiftTxt(x))}</td>`;
        }
        body += '</tr>';
      }
    }
    const foot = `<tr class="sum"><td class="item">異常格數</td>${r.groups.map((g) => c.cips.map((p) => { const a = colAbn[`${g}|${p}`]; return `<td class="${a.o ? 'o' : a.y ? 'y' : ''}">${a.o + a.y ? `${a.o ? `<b>橘 ${a.o}</b>` : ''}${a.y ? `<span>${a.o ? ' ' : ''}黃 ${a.y}</span>` : ''}` : '—'}</td>`; }).join('')).join('')}</tr>`;
    return `<table class="lt ${dens}"><thead>${head}</thead><tbody>${body}${foot}</tbody></table>`;
  }

  // ================================================================ plots
  const baseLayout = (h) => ({
    height: h, margin: { l: 52, r: 12, t: 28, b: 40 }, paper_bgcolor: '#fff', plot_bgcolor: '#fff',
    font: { family: 'Segoe UI, Microsoft JhengHei, Noto Sans TC, Arial', size: 11, color: '#1c2430' },
    xaxis: { gridcolor: '#eef1f5', linecolor: '#d5dbe3', automargin: true, tickfont: { size: 10, color: '#667085' } },
    yaxis: { gridcolor: '#eef1f5', linecolor: '#d5dbe3', automargin: true, tickfont: { size: 10, color: '#667085' }, exponentformat: 'e' },
    legend: { orientation: 'h', x: 1, xanchor: 'right', y: 1.02, yanchor: 'bottom', font: { size: 10.5 } },
    hovermode: 'closest',
  });
  const CFG = { displaylogo: false, responsive: true, modeBarButtonsToRemove: ['lasso2d', 'select2d', 'toggleSpikelines'] };
  const sample = (arr, max) => (arr.length <= max ? arr : arr.filter((_, i) => i % Math.ceil(arr.length / max) === 0));
  const axTitle = (n, extra = '') => ({ text: `${short(n)}${unit(n) ? ` (${unit(n)})` : ''}${extra}`, font: { size: 10.5, color: '#667085' } });
  const isLog = (name) => itemOf(name)?.metric === 'fold';
  /** expected sign of the raw-value correlation (rate items: failing readings are LOW, so the sign flips) */
  const rawSign = (watName, sign) => (itemOf(watName)?.metric === 'rate' ? -sign : sign);
  function band(x0, x1, lo, hi, color) {
    return [
      { type: 'scatter', mode: 'lines', x: [x0, x1], y: [lo, lo], line: { width: 0 }, hoverinfo: 'skip', showlegend: false },
      { type: 'scatter', mode: 'lines', x: [x0, x1], y: [hi, hi], line: { width: 0 }, fill: 'tonexty', fillcolor: color, hoverinfo: 'skip', showlegend: false },
    ];
  }
  const hline = (x0, x1, y, color, dash, width = 1.2, name) => ({ type: 'scatter', mode: 'lines', x: [x0, x1], y: [y, y], line: { color, width, dash }, hoverinfo: name ? 'name' : 'skip', name: name || '', showlegend: false });

  // ---- trend x-axis (v3.1): default = wafer order (one point per wafer, no stacking on same-day dates); user picks the ordering column and may plot its value on x
  /** candidate ordering columns: datetime columns, wafer / lot id, then numeric columns that look like a sequence */
  function orderCols() {
    const cs = S.ds.columns, c = S.cfg;
    const dt = cs.filter((x) => x.type === 'datetime').map((x) => x.name);
    const seq = cs.filter((x) => x.type === 'number' && !itemOf(x.name) && /time|date|seq|order|slot|run|step|idx|index|序|時間|日期/i.test(x.name)).map((x) => x.name);
    return [...new Set([...dt, c.waferCol, c.lotCol, ...seq].filter(Boolean))];
  }
  const orderBy = () => (S.trend.by && S.ds.columns.some((x) => x.name === S.trend.by) ? S.trend.by : S.cfg.dateCol || S.cfg.waferCol);
  const colType = (n) => S.ds.columns.find((x) => x.name === n)?.type || 'text';
  /** rows sorted by the ordering column (ties → wafer id, natural order) */
  function orderRows(rows) {
    const by = orderBy(), isTxt = colType(by) === 'text', w = S.cfg.waferCol;
    return rows.slice().sort((a, b) => {
      const va = a[by], vb = b[by];
      if (va != null && vb != null && va !== '' && vb !== '') { const d = isTxt ? E.natCmp(va, vb) : va - vb; if (d) return d; }
      return E.natCmp(a[w], b[w]);
    });
  }
  /** x values for ordered rows: wafer sequence (default) or the ordering column's own value (date / number columns only) */
  function trendX(ord) {
    const by = orderBy(), t = colType(by), useCol = S.trend.x === 'col' && t !== 'text';
    const xs = useCol ? ord.map((q) => q[by]) : ord.map((_, i) => i);
    return { xs, useCol, type: useCol ? (t === 'datetime' ? 'date' : 'linear') : 'linear', title: useCol ? by : `wafer 順序（依 ${short(by)}）`, wrap: useCol && t === 'datetime' ? (v) => new Date(v) : (v) => v };
  }
  /** v3.12 x ticks for wafer-order charts: k evenly spaced positions snapped to where the ordering column changes value (new day / lot), labelled with that value */
  function seqTicks(ord, k) {
    const n = ord.length; if (!n) return null;
    const by = orderBy(), t = colType(by);
    const lab = (row) => { const v = row[by]; if (v == null || v === '') return ''; if (t === 'datetime') { const d = v instanceof Date ? v : App.toDate(v); return d ? App.fmtDate(d).slice(5, 10) : String(v); } return typeof v === 'number' ? f4(v) : String(v).length > 10 ? String(v).slice(0, 10) + '…' : String(v); };
    const yr = (row) => { const v = row[by]; const d = t === 'datetime' ? (v instanceof Date ? v : App.toDate(v)) : null; return d ? d.getFullYear() : null; };
    const multiYear = t === 'datetime' && yr(ord[0]) != null && yr(ord[n - 1]) != null && yr(ord[0]) !== yr(ord[n - 1]);
    const labY = multiYear ? (row) => { const v = row[by]; const d = v instanceof Date ? v : App.toDate(v); return d ? App.fmtDate(d).slice(2, 10) : lab(row); } : lab;
    const kk = Math.max(2, Math.min(k, n)), step = (n - 1) / (kk - 1), vals = [], txts = [];
    for (let i = 0; i < kk; i++) {
      const idx = Math.round(i * step), lo = Math.max(1, Math.round(idx - step / 2)), hi = Math.min(n - 1, Math.round(idx + step / 2));
      let best = idx, bestD = Infinity;   // nearest boundary where the label changes
      for (let j = lo; j <= hi; j++) if (labY(ord[j]) !== labY(ord[j - 1]) && Math.abs(j - idx) < bestD) { best = j; bestD = Math.abs(j - idx); }
      if (i === 0) best = 0;
      const txt = labY(ord[best]);
      if (txts.length && txts[txts.length - 1] === txt) continue;
      vals.push(best); txts.push(txt);
    }
    return { tickvals: vals, ticktext: txts };
  }
  const trendXCtrl = () => `<span>X 軸</span><span class="chips"><span class="chip ${S.trend.x !== 'col' ? 'on' : ''}" data-x="seq">wafer 順序</span><span class="chip ${S.trend.x === 'col' ? 'on' : ''}" data-x="col" ${colType(orderBy()) === 'text' ? 'title="排序欄是文字，無法當 X 值" style="opacity:.45"' : ''}>欄位值</span></span>
    <span>排序依</span><select data-xby>${orderCols().map((n) => `<option value="${esc(n)}" ${n === orderBy() ? 'selected' : ''}>${esc(short(n))}</option>`).join('')}</select>`;
  function bindTrendX(el, redraw) {
    el.querySelectorAll('[data-x]').forEach((x) => (x.onclick = () => { S.trend.x = x.dataset.x; S.dirty.report = true; S.dirty.trend = true; redraw(); }));
    el.querySelectorAll('[data-xby]').forEach((s) => (s.onchange = () => { S.trend.by = s.value; S.dirty.report = true; S.dirty.trend = true; redraw(); }));
  }

  /** Trend: BSL grey cloud + reference band (K: ±1σ/±2σ, fold: ×/÷ thresholds on log axis, rate: fixed value line), CIP coloured on top */
  function trendFig(itemName, group, h = 250, opts = {}) {
    const c = S.cfg, r = S.res, it = itemOf(itemName), th = r.th;
    const rows = (r.byG.get(group) || S.ds.rows).filter((x) => num(x[itemName]) != null && (!isLog(itemName) || x[itemName] > 0));
    const sorted = orderRows(rows), tx = trendX(sorted), useDate = tx.type === 'date';
    const pts = sorted.map((x, i) => ({ x: tx.xs[i], y: x[itemName], w: x[c.waferCol], c: r.cOf(x) }));
    const xs = pts.map((p) => p.x).filter((v) => v != null);
    const xmin = xs.length ? (useDate ? new Date(Math.min(...xs)) : Math.min(...xs)) : 0, xmax = xs.length ? (useDate ? new Date(Math.max(...xs)) : Math.max(...xs)) : 1;
    const bsl = pts.filter((p) => p.c === c.baseline);
    const c0 = Object.values(r.cells[itemName]?.[group] || {})[0];
    const data = [], shapes = [];
    const tol = it.metric === 'rate' ? Math.max(1e-6, Math.abs(it.target) * 0.005) : 0;
    const isFail = (y) => it.metric === 'rate' && Math.abs(y - it.target) > tol;
    if (it.metric === 'fold' && c0?.bmedian > 0) {
      const m = c0.bmedian;
      data.push(...band(xmin, xmax, m / th.fO, m * th.fO, 'rgba(233,237,242,.75)'), ...band(xmin, xmax, m / th.fG, m * th.fG, 'rgba(214,221,230,.85)'));
      data.push(hline(xmin, xmax, m, '#6b7684', 'dash', 1.2, `BSL median ${f4(m)}`));
    } else if (it.metric === 'rate') {
      data.push(hline(xmin, xmax, it.target, '#1e8e4e', 'dot', 1.4, `固定值 ${f4(it.target)}`));
    } else if (c0?.bmean != null && c0.bsd > 0) {
      const bm = c0.bmean, bs = c0.bsd;
      shapes.push({ type: 'rect', xref: 'paper', x0: 0, x1: 1, y0: bm - 2 * bs, y1: bm + 2 * bs, fillcolor: '#e9edf2', opacity: 0.55, line: { width: 0 }, layer: 'below' });
      shapes.push({ type: 'rect', xref: 'paper', x0: 0, x1: 1, y0: bm - bs, y1: bm + bs, fillcolor: '#dde3ea', opacity: 0.7, line: { width: 0 }, layer: 'below' });
      shapes.push({ type: 'line', xref: 'paper', x0: 0, x1: 1, y0: bm, y1: bm, line: { color: '#6b7684', width: 1.2, dash: 'dash' } });
    }
    const big = opts.big, mini = opts.mini, many = opts.compact && c.cips.length > 3;   // many conditions on a small chart → short legend names
    const bShow = sample(bsl, mini ? 700 : 1500);
    const bFail = bShow.map((p) => isFail(p.y));
    data.push(tag({ type: 'scatter', mode: 'markers', name: many ? `BSL ${c.baseline}` : `BSL ${c.baseline}（N ${bsl.length}）${it.metric === 'rate' && c0 ? `  異常 ${pct(c0.rateB)}` : ''}`, x: bShow.map((p) => p.x), y: bShow.map((p) => p.y), text: bShow.map((p) => p.w),
      marker: { color: bFail.some(Boolean) ? bFail.map((f) => (f ? '#4b5563' : condColor(c.baseline))) : condColor(c.baseline), size: big ? 6 : opts.dense ? 2.5 : mini ? 3.5 : 4.5 }, hovertemplate: '%{text}<br>%{y}<extra>BSL</extra>', meta: bFail.some(Boolean) ? { fail: bFail } : {} }, c.baseline, 'pts'));
    for (const p of c.cips) {
      const cpAll = pts.filter((q) => q.c === p), cp = mini ? sample(cpAll, 900) : cpAll;   // v3.8: thumbnails cap CIP points too (stats use every wafer)
      if (!cp.length) continue;
      const cell = r.cells[itemName]?.[group]?.[p];
      const lab = !cell || cell.level === 'na' ? '' : `  ${shiftTxt(cell)}`;
      data.push(tag({ type: 'scatter', mode: 'markers', name: many ? `${p}${lab}` : `CIP ${p}${lab}（N ${cpAll.length}）`, x: cp.map((q) => q.x), y: cp.map((q) => q.y), text: cp.map((q) => q.w),
        marker: { color: condColor(p), size: cp.map((q) => (isFail(q.y) ? (big ? 11 : 8.5) : big ? 8 : opts.dense ? 3.5 : mini ? 5 : 7)), symbol: cp.map((q) => (isFail(q.y) ? 'diamond' : 'circle')),
          line: { width: cp.map((q) => (isFail(q.y) ? 1.4 : 0)), color: cp.map((q) => (isFail(q.y) ? '#c2410c' : condColor(p))) } },
        hovertemplate: `%{text}<br>%{y}<extra>${esc(p)}</extra>` }, p, 'pts'));
      const cx = cp.map((q) => q.x).filter((v) => v != null), x0 = useDate ? new Date(Math.min(...cx)) : Math.min(...cx), x1 = useDate ? new Date(Math.max(...cx)) : Math.max(...cx);
      const ref = it.metric === 'fold' ? cell?.median : it.metric === 'rate' ? null : cell?.mean;
      if (ref != null) data.push(tag(hline(x0, x1, ref, condColor(p), 'solid', mini ? 1.8 : 2.2), p, 'line'));
    }
    const L = baseLayout(h);
    L.shapes = shapes;
    L.xaxis.type = tx.type; L.xaxis.zeroline = false;
    L.xaxis.title = { text: tx.title, font: { size: 10.5, color: '#667085' } };
    if (!tx.useCol && !opts.noSeqTicks) { const tk = seqTicks(sorted, opts.mini ? 3 : opts.big ? 10 : opts.compact ? 5 : 7); if (tk) { L.xaxis.tickmode = 'array'; L.xaxis.tickvals = tk.tickvals; L.xaxis.ticktext = tk.ticktext; L.xaxis.tickangle = 0; } }
    L.yaxis.title = axTitle(itemName, isLog(itemName) ? '，log' : '');
    if (isLog(itemName)) L.yaxis.type = 'log';
    if (opts.compact) { L.showlegend = true; L.legend = { orientation: 'h', x: 0, xanchor: 'left', y: 1.02, yanchor: 'bottom', font: { size: many ? 10 : 11 }, itemwidth: 30 }; L.margin = { l: 46, r: 8, t: many ? 46 : 26, b: 34 }; }
    if (mini) { L.showlegend = false; L.margin = { l: 46, r: 8, t: 8, b: 34 }; }
    if (mini) { L.xaxis.title = null; L.yaxis.title = null; L.margin = { l: 42, r: 6, t: 6, b: 24 }; L.xaxis.tickfont.size = 9; L.yaxis.tickfont.size = 9; L.xaxis.nticks = 4; L.yaxis.nticks = 5; }
    return { data: orderTraces(data), layout: L };
  }

  // ---- v3.8 Normal Quantile plot (JMP Fit Y by X): x = item value, y = normal quantile (probability ticks), one series per condition
  function qStats(itemName, group) {
    const r = S.res, c = S.cfg, it = itemOf(itemName);
    const rows = (r.byG.get(group) || S.ds.rows).filter((x) => num(x[itemName]) != null);
    return E.quantile(rows, it, c, r.cOf);
  }
  function qFig(itemName, group, h = 250, opts = {}) {
    const c = S.cfg, Q = opts.stats || qStats(itemName, group), mini = opts.mini;
    const conds = [c.baseline, ...c.cips].filter((cc) => Q.series[cc]); if (!conds.length) return null;
    const data = [];
    for (const cc of conds) {
      const sr = Q.series[cc], isB = cc === c.baseline;
      data.push(tag({ type: 'scatter', mode: 'lines+markers', name: `${isB ? 'BSL' : 'CIP'} ${cc}（N ${sr.n}）`, x: sr.x, y: sr.z, text: sr.p.map((p) => `${(p * 100).toFixed(p < 0.01 || p > 0.99 ? 2 : 1)}%`),
        line: { color: condColor(cc), width: mini ? 1.4 : 1.8, shape: 'linear' }, marker: { color: condColor(cc), size: isB ? (mini ? 3.5 : 4.5) : mini ? 5 : 6.5 },
        hovertemplate: `%{x}<br>%{text}<extra>${esc(cc)}</extra>` }, cc, 'pts'));
    }
    const L = baseLayout(h);
    L.yaxis.tickmode = 'array'; L.yaxis.tickvals = Q.ticks.map((t) => t.z); L.yaxis.ticktext = Q.ticks.map((t) => String(t.p)); L.yaxis.range = [-3.9, 3.9]; L.yaxis.zeroline = false;
    L.yaxis.title = { text: 'Normal Quantile', font: { size: 10.5, color: '#667085' } };
    L.xaxis.title = axTitle(itemName, Q.log ? '，log' : ''); if (Q.log) L.xaxis.type = 'log'; L.xaxis.zeroline = false;
    if (opts.compact) { L.showlegend = true; L.legend = { orientation: 'h', x: 0, xanchor: 'left', y: 1.02, yanchor: 'bottom', font: { size: 11 } }; L.margin = { l: 50, r: 8, t: 26, b: 34 }; }
    if (mini) { L.showlegend = false; L.xaxis.title = null; L.yaxis.title = null; L.margin = { l: 44, r: 6, t: 6, b: 24 }; L.xaxis.tickfont.size = 9; L.yaxis.tickfont.size = 9; L.xaxis.nticks = 5; L.yaxis.tickvals = [-2.326, -1.282, 0, 1.282, 2.326]; L.yaxis.ticktext = ['0.01', '0.1', '0.5', '0.9', '0.99']; }
    return { data: orderTraces(data), layout: L };
  }
  function renderQuantile() {
    S.dirty.qt = false; resetPlotQ();
    const r = S.res, c = S.cfg, el = $('quant'), mode = S.mode;
    el.querySelectorAll('.js-plotly-plot').forEach((p) => Plotly.purge(p));
    const mine = sortLayer(r.items.filter((i) => i.kind === mode));
    const abn = mine.filter((it) => isAbnL(itemWorst(it, mode)));
    const list = S.qt.mode === 'abn' ? abn : mine;
    const G = r.groups;
    el.innerHTML = `<div class="ctrl">
        <span>顯示</span><span class="chips"><span class="chip ${S.qt.mode === 'abn' ? 'on' : ''}" data-qmode="abn">異常與觀察（${abn.length}）</span><span class="chip ${S.qt.mode === 'all' ? 'on' : ''}" data-qmode="all">全部 ${MOD[mode]}（${mine.length}）</span></span>
      </div>
      ${list.length ? `<div class="tmx" style="grid-template-columns:150px repeat(${G.length}, minmax(${G.length > 4 ? 200 : 240}px, 1fr))">
        <div class="th corner">${esc(c.groupCol ? `${c.groupCol} →` : '')}</div>${G.map((g) => `<div class="th">${esc(c.groupCol ? g : `${c.cips.join('、')} vs ${c.baseline}`)}</div>`).join('')}
        ${list.map((it) => `<div class="rh ${itemWorst(it, mode)}"><b>${esc(short(it.name))}</b><span>${esc(unit(it.name))}</span><span>${esc(RU.byId(it.cat).label.split('（')[0])}${it.metric === 'fold' ? '・log 軸' : ''}</span></div>` +
          G.map((g) => { const x0 = r.cells[it.name][g];
            return `<div class="mc ${cellWorst(x0, it.kind)}" data-qitem="${esc(it.name)}" data-qgroup="${esc(g)}" data-item="${esc(it.name)}" data-group="${esc(g)}" data-cip="${esc(c.cips[0])}" title="點擊放大"><div class="mh">${c.cips.map((p) => `<span class="pill ${x0[p].level}">${c.cips.length > 1 ? `${esc(p)} ` : ''}${esc(shiftTxt(x0[p]))}</span>`).join('')}</div><div class="plot"></div></div>`; }).join('')).join('')}</div>` : `<div class="empty">目前沒有黃燈或橘燈的 ${MOD[mode]} item。切換到「全部 ${MOD[mode]}」可以看全部 quantile plot。</div>`}`;
    el.querySelectorAll('[data-qmode]').forEach((x) => (x.onclick = () => { S.qt.mode = x.dataset.qmode; renderQuantile(); }));
    if (ioP) ioP.disconnect();
    ioP = new IntersectionObserver((ents) => ents.forEach((en) => {
      if (!en.isIntersecting) return;
      const cell = en.target; ioP.unobserve(cell);
      queuePlot(cell.querySelector('.plot'), () => qFig(cell.dataset.qitem, cell.dataset.qgroup, 230, { mini: true }));
    }), { rootMargin: '300px' });
    el.querySelectorAll('.mc').forEach((x) => ioP.observe(x));
  }
  let ioP = null;

  function waferInfo() {
    if (S._wInfo && S._wInfo.res === S.res) return S._wInfo.m;
    const m = new Map();
    for (const r of S.ds.rows) m.set(r[S.cfg.waferCol], { c: S.res.cOf(r), g: S.res.gOf(r) });
    S._wInfo = { res: S.res, m };
    return m;
  }
  function siteTableFor(name) {
    for (const d of S.siteDs || []) {
      if (!d.columns.some((c) => c.name === name)) continue;
      const wc = (d.columns.find((c) => c.role === 'wafer') || {}).name || S.cfg.waferCol;
      const xc = (d.columns.find((c) => c.role === 'x') || {}).name, yc = (d.columns.find((c) => c.role === 'y') || {}).name;
      const rc = d.columns.find((c) => c.name === 'R (mm)') ? 'R (mm)' : null;
      if (!rc && !(xc && yc)) continue;
      return { d, wc, R: (r) => (rc ? num(r[rc]) : num(r[xc]) != null && num(r[yc]) != null ? Math.hypot(r[xc], r[yc]) : null) };
    }
    return null;
  }
  const hasRadial = (name) => !!siteTableFor(name);
  /** Radial profile: site value vs R, BSL grey vs CIP coloured, with mean line per radius */
  function radialFig(itemName, group, h = 250, opts = {}) {
    const c = S.cfg, st = siteTableFor(itemName); if (!st) return null;
    const wi = waferInfo();
    const conds = [c.baseline, ...c.cips];
    const acc = new Map(conds.map((cd) => [cd, []]));
    for (const r of st.d.rows) {
      const v = num(r[itemName]), R = st.R(r), w = wi.get(r[st.wc]);
      if (v == null || R == null || !w || (group !== '全部' && w.g !== group) || !acc.has(w.c)) continue;
      acc.get(w.c).push({ R: Math.round(R), v, w: r[st.wc] });
    }
    const data = [];
    conds.forEach((cd, i) => {
      const a = acc.get(cd); if (!a.length) return;
      const col = condColor(cd), off = (i - (conds.length - 1) / 2) * 2.2;
      const sh = cd === c.baseline ? sample(a, 2500) : a;
      data.push(tag({ type: 'scatter', mode: 'markers', name: `${cd === c.baseline ? 'BSL' : 'CIP'} ${cd}`, showlegend: false, x: sh.map((p) => p.R + off), y: sh.map((p) => p.v), text: sh.map((p) => p.w),
        marker: { color: col, size: cd === c.baseline ? 3.5 : 5, opacity: cd === c.baseline ? 0.45 : 0.75 }, hovertemplate: `%{text}<br>R %{x:.0f} mm<br>%{y}<extra>${esc(cd)}</extra>` }, cd, 'pts'));
      const byR = new Map(); a.forEach((p) => { if (!byR.has(p.R)) byR.set(p.R, []); byR.get(p.R).push(p.v); });
      const rs = [...byR.keys()].sort((x, y) => x - y);
      data.push(tag({ type: 'scatter', mode: 'lines+markers', name: `${cd === c.baseline ? 'BSL' : 'CIP'} ${cd} mean`, x: rs.map((x) => x + off), y: rs.map((x) => App.stats(byR.get(x)).mean),
        line: { color: col, width: 2.4 }, marker: { size: 7, color: col } }, cd, 'line'));
    });
    const L = baseLayout(h);
    L.xaxis.title = { text: '半徑 R (mm)，0 = center', font: { size: 10.5, color: '#667085' } };
    L.yaxis.title = axTitle(itemName);
    if (opts.compact) { L.showlegend = false; L.margin = { l: 46, r: 8, t: 8, b: 34 }; }
    return { data: orderTraces(data), layout: L };
  }

  /** Correlation scatter coloured by condition, with per-condition fit (log-y fit for fold items) */
  function corrFig(yName, xName, group, h = 520, compact, opts = {}) {
    const c = S.cfg, r = S.res, ly = isLog(yName), lx = isLog(xName);
    const conds = (opts.conds || [c.baseline, ...c.cips]).filter((cd) => cd === c.baseline || c.cips.includes(cd));
    const rows = (group && group !== '全部' ? r.byG.get(group) || [] : S.ds.rows).filter((x) => num(x[yName]) != null && num(x[xName]) != null && (!ly || x[yName] > 0) && (!lx || x[xName] > 0) && (!opts.conds || conds.includes(r.cOf(x))));
    const ty = (v) => (ly ? Math.log10(v) : v), tx = (v) => (lx ? Math.log10(v) : v), uy = (v) => (ly ? 10 ** v : v), ux = (v) => (lx ? 10 ** v : v);
    const data = [], stats = [];
    for (const cd of conds) {
      const rr = rows.filter((x) => r.cOf(x) === cd);
      if (!rr.length) continue;
      const col = condColor(cd);
      const shown = sample(rr, cd === c.baseline ? 4000 : 3000);   // v3.10: SVG for every condition (scattergl sits on a canvas under the SVG layer, so a 10k-wafer CIP could never be dragged above the BSL); the fit uses all rows
      data.push(tag({ type: 'scatter', mode: 'markers', name: `${cd === c.baseline ? 'BSL' : 'CIP'} ${cd}`, x: shown.map((x) => x[xName]), y: shown.map((x) => x[yName]),
        text: shown.map((x) => x[c.waferCol]), marker: { color: col, size: cd === c.baseline ? 5 : 8 },
        hovertemplate: '%{text}<br>x %{x}<br>y %{y}<extra></extra>' }, cd, 'pts'));
      const f = App.statsLib.linreg(rr.map((x) => tx(x[xName])), rr.map((x) => ty(x[yName])));
      stats.push({ cond: cd, ...f });
      if (f.b != null) {
        const xx = Array.from({ length: 12 }, (_, i) => f.xmin + ((f.xmax - f.xmin) * i) / 11);
        data.push(tag({ type: 'scatter', mode: 'lines', x: xx.map(ux), y: xx.map((v) => uy(f.predict(v))), line: { color: col, width: 2 }, showlegend: false, hoverinfo: 'skip' }, cd, 'line'));
      }
    }
    const all = App.statsLib.linreg(rows.map((x) => tx(x[xName])), rows.map((x) => ty(x[yName])));
    stats.push({ cond: '全部', ...all });
    const L = baseLayout(h);
    L.xaxis.title = axTitle(xName, lx ? '，log' : ''); L.yaxis.title = axTitle(yName, ly ? '，log' : '');
    if (lx) L.xaxis.type = 'log';
    if (ly) L.yaxis.type = 'log';
    if (compact) L.margin = { l: 46, r: 8, t: 22, b: 36 };
    return { data: orderTraces(data), layout: L, stats, n: rows.length, logNote: ly || lx };
  }
  /** small charts are static (light, click → floating window); big ones interactive */
  function plotInto(div, fig, stat) { if (fig) Plotly.newPlot(div, fig.data, fig.layout, stat ? { staticPlot: true, responsive: true } : CFG).then((gd) => bindHi(gd)); }
  /** v3.8 render queue: matrix thumbnails are drawn one per macrotask (visible ones first), so scrolling and clicks stay responsive while 20–40 charts fill in */
  const plotQ = { q: [], busy: false, gen: 0 };
  function queuePlot(div, mk) {
    plotQ.q.push({ div, mk, gen: plotQ.gen });
    if (!plotQ.busy) drainPlots();
  }
  function drainPlots() {
    const job = plotQ.q.shift(); if (!job) { plotQ.busy = false; return; }
    plotQ.busy = true;
    setTimeout(() => { try { if (job.gen === plotQ.gen && job.div.isConnected) plotInto(job.div, job.mk(), true); } catch (e) { console.error(e); } drainPlots(); }, 0);
  }
  const resetPlotQ = () => { plotQ.gen++; plotQ.q.length = 0; };
  // ---- v3.4 live condition style: highlight on legend click, restyle colours / reorder layers on every chart currently in the page
  /** blend a #rrggbb colour towards white: tint('#1f3fbf', 0.75) → light blue (JMP's de-emphasised series look) */
  const tint = (hex, f = 0.75) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim()); if (!m) return hex; const n = parseInt(m[1], 16); const ch = (v) => Math.round(v + (255 - v) * f); return `rgb(${ch(n >> 16)},${ch((n >> 8) & 255)},${ch(n & 255)})`; };
  /** legend click = highlight that condition (click again = back); double-click = clear all. Hiding traces is gone. */
  function bindHi(gd) {
    if (!gd || gd._hiBound || !gd.on) return; gd._hiBound = true;
    gd.on('plotly_legendclick', (ev) => { const tr = ev.data[ev.curveNumber], cd = tr && tr.meta && tr.meta.cond; if (!cd) return false; if (S.vis.hi.has(cd)) S.vis.hi.delete(cd); else S.vis.hi.add(cd); applyVis(); return false; });
    gd.on('plotly_legenddoubleclick', () => { S.vis.hi.clear(); applyVis(); return false; });
  }
  const allPlots = () => [...document.querySelectorAll('.js-plotly-plot')].filter((g) => g.data && g._fullLayout);
  /** push S.vis (colours, order, highlight) onto every live chart: one Plotly.react per chart (no recompute); visible charts now, hidden tabs in idle batches */
  function visData(gd) {
    const hi = S.vis.hi, anyHi = hi.size > 0;
    let touched = false;
    for (const t of gd.data) {
      const cd = t.meta && t.meta.cond; if (!cd) continue; touched = true;
      const dim = anyHi && !hi.has(cd), col = dim ? tint(condColor(cd), 0.78) : condColor(cd), role = t.meta.role;
      if (t.marker) { t.marker.color = t.meta.fail ? t.meta.fail.map((f) => (f ? (dim ? tint('#4b5563', 0.78) : '#4b5563') : col)) : col; if (t.marker.line && t.marker.line.color && !Array.isArray(t.marker.line.color)) t.marker.line.color = col; }
      if (t.line) t.line.color = col;
      if (role === 'box') t.fillcolor = (dim ? tint(condColor(cd), 0.78) : condColor(cd)) + (dim ? '' : '33');
      t.opacity = 1;
      if (t.showlegend !== false) t.legendrank = 1000 + visRank(cd);
    }
    if (!touched) return null;
    return gd.data.map((t, i) => ({ t, i, r: t.meta && t.meta.cond ? -visRank(t.meta.cond) + (hi.has(t.meta.cond) ? 1e4 : 0) : -1e6 })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.t);
  }
  function visApplyOne(gd) {
    try { const data = visData(gd); if (!data) return; const cx = gd._context || {}; Plotly.react(gd, data, gd.layout, { displaylogo: false, responsive: true, staticPlot: !!cx.staticPlot, displayModeBar: cx.displayModeBar, modeBarButtonsToRemove: cx.modeBarButtonsToRemove || CFG.modeBarButtonsToRemove }).then(bindHi); } catch (e) { console.warn('applyVis', e); }
  }
  let visQueue = [], visTimer = 0;
  function applyVis() {
    const all = allPlots(), vis = all.filter((g) => g.offsetParent !== null), hid = all.filter((g) => g.offsetParent === null);
    vis.forEach(visApplyOne);
    visQueue = hid; clearTimeout(visTimer);
    const step = () => { const batch = visQueue.splice(0, 4); batch.forEach(visApplyOne); if (visQueue.length) visTimer = setTimeout(step, 30); };
    if (hid.length) visTimer = setTimeout(step, 30);
    document.querySelectorAll('[data-conddot]').forEach((d) => (d.style.background = condColor(d.dataset.conddot)));
    document.querySelectorAll('.cchip').forEach((d) => d.classList.toggle('hi', S.vis.hi.has(d.dataset.cond)));
  }
  const fluid = (fig) => { if (fig) { delete fig.layout.height; fig.layout.autosize = true; } return fig; };

  // ================================================================ what to plot for a finding
  /** second chart of a finding: correlation with the related item, or radial profile */
  function partnerFig(f, h, compact = true) {
    const it = f.cell.item, g = f.cell.group;
    if (f.type === 'var' || (f.varOf && f.which === 'wiw' && it.kind === 'inline')) return f.which === 'wiw' && hasRadial(it.name) ? { kind: 'rad', title: `${short(it.name)} 徑向分布`, fig: radialFig(it.name, g, h, { compact }) } : null;
    if (it.kind === 'wat') {
      // partner = same-layer inline with a real relation; else the strongest adjacent-layer item; else the first same-layer item
      const dirS = Math.sign(f.cell.dir ?? f.cell.k) || 1, byK = (a, b) => Math.abs(b.k) - Math.abs(a.k);
      const st = (r) => RU.relOf(r, dirS);
      const same = (f.rel || []).filter((x) => st(x) === 'strong')[0] || (f.rel || []).filter((x) => st(x) === 'weak')[0];
      const xr = (f.xrel || []).filter((x) => st(x) === 'strong').sort(byK)[0];
      const rel = (same && st(same) === 'strong' ? same : xr) || same || f.rel.find((x) => x.k != null);
      if (!rel) return null;
      const cf = corrFig(it.name, rel.item.name, g, h, compact), sc = cf.stats.find((s) => s.cond === '全部');
      const rv = sc.r != null ? Math.abs(sc.r) : null;
      const relSt = st(rel);
      const expTxt = `${rel.layer ? `鄰層 ${rel.layer}，` : ''}${relSt === 'flat' ? '此 item 未偏移' : relSt === 'opp' ? '反向' : rv == null ? '' : rv >= 0.5 ? '有關聯' : rv >= 0.3 ? '弱關聯' : '關聯性不大'}${rel.sign ? `，預期${rawSign(it.name, rel.sign) < 0 ? '負' : '正'}相關` : ''}`;
      return { kind: 'corr', y: it.name, x: rel.item.name, title: `${short(it.name)} vs ${short(rel.item.name)}`, note: `${expTxt}${cf.logNote ? '（log）' : ''}`, fig: cf };
    }
    const rel = f.rel.find((x) => x.cell && x.cell.level !== 'na');
    if (rel) {
      const sg = rawSign(rel.item.name, rel.sign), cf = corrFig(rel.item.name, it.name, g, h, compact), sc = cf.stats.find((s) => s.cond === '全部');
      return { kind: 'corr', y: rel.item.name, x: it.name, title: `${short(rel.item.name)} vs ${short(it.name)}`, note: `${sc.r != null ? (Math.abs(sc.r) >= 0.5 ? '有關聯' : Math.abs(sc.r) >= 0.3 ? '弱關聯' : '關聯性不大') + '，' : ''}預期${sg < 0 ? '負' : '正'}相關`, fig: cf };
    }
    return hasRadial(it.name) ? { kind: 'rad', title: `${short(it.name)} 徑向分布`, fig: radialFig(it.name, g, h, { compact }) } : null;
  }
  const mainFig = (f, h) => ({ title: `${short(f.cell.item.name)} trend${isLog(f.cell.item.name) ? '（log 軸）' : ''}`, fig: trendFig(f.cell.item.name, f.cell.group, h, { compact: true }) });

  // ================================================================ report (dashboard)
  /** compact count pills: 橘 3 · 黃 3 · 綠 25 */
  function countPills(mode) {
    const r = S.res, cnt = r.cnt[mode];
    return `<span class="kc orange">橘 <b>${cnt.orange}</b></span><span class="kc yellow">黃 <b>${cnt.yellow}</b></span><span class="kc green">綠 <b>${cnt.green}</b></span>${mode === 'inline' && (r.varCnt.orange + r.varCnt.yellow) ? `<span class="kc ${r.varCnt.orange ? 'orange' : 'yellow'}">變異 <b>${r.varCnt.orange + r.varCnt.yellow}</b></span>` : ''}${cnt.na ? `<span class="kc na">灰 <b>${cnt.na}</b></span>` : ''}`;
  }
  function kpiChips(mode) {
    const r = S.res, cnt = r.cnt[mode];
    const total = cnt.green + cnt.yellow + cnt.orange + cnt.na;
    return `<span class="kc"><b>${total}</b>判定格</span><span class="kc green"><b>${cnt.green}</b>綠 match</span><span class="kc yellow"><b>${cnt.yellow}</b>黃 觀察</span><span class="kc orange"><b>${cnt.orange}</b>橘 需關注</span>${mode === 'inline' ? `<span class="kc ${r.varCnt.orange ? 'orange' : r.varCnt.yellow ? 'yellow' : 'green'}"><b>${r.varCnt.orange + r.varCnt.yellow}</b>變異放大</span>` : ''}${cnt.na ? `<span class="kc na"><b>${cnt.na}</b>無法判定</span>` : ''}`;
  }
  function ctrlBar() {
    const c = S.cfg;
    const opt = (list, cur) => list.map((n) => `<option ${n === cur ? 'selected' : ''}>${esc(n)}</option>`).join('');
    const condVals = Object.keys(c.condCounts || {});
    return `<div class="r-ctrl no-print">
      <label>分組欄 <select id="rGroup"><option value="">（不分組）</option>${opt(groupCands(), c.groupCol)}</select></label>
      <label>比較欄 <select id="rCond">${opt(condCands(), c.condCol)}</select></label>
      <label>BSL <select id="rBase">${opt(condVals, c.baseline)}</select></label>
      <span class="lab">CIP</span><span class="chips">${condVals.filter((v) => v !== c.baseline).map((v) => `<span class="chip ${c.cips.includes(v) ? 'on' : ''}" data-rcip="${esc(v)}">${esc(v)}</span>`).join('')}</span>
${S.siteLevel ? `<span class="lab">粒度</span>${grainSeg()}` : ''}${linkChip()}</div>`;
  }
  function bindCtrl(el) {
    const c = S.cfg;
    el.querySelector('#rGroup').onchange = (e) => { c.groupCol = e.target.value || ''; generate(); };
    el.querySelector('#rCond').onchange = (e) => { c.condCol = e.target.value; E.setCond(c, S.ds); generate(); };
    el.querySelector('#rBase').onchange = (e) => { c.baseline = e.target.value; c.cips = Object.keys(c.condCounts).filter((v) => v !== c.baseline); generate(); };
    el.querySelectorAll('[data-rcip]').forEach((x) => (x.onclick = () => {
      const v = x.dataset.rcip, on = c.cips.includes(v);
      if (on && c.cips.length === 1) { App.toast('至少要保留一個 CIP', 'err'); return; }
      c.cips = on ? c.cips.filter((y) => y !== v) : [...c.cips, v];
      c.cips.sort((a, b) => Object.keys(c.condCounts).indexOf(a) - Object.keys(c.condCounts).indexOf(b));
      generate();
    }));
  }

  function renderReport() {
    S.dirty.report = false;
    const r = S.res, c = S.cfg, el = $('report'), mode = S.mode;
    const fs = r.findings[mode], na = r.naList[mode], lvOf = r.lvOf;
    const d = (x) => App.fmtDate(x).slice(0, 10);
    const its = r.items.filter((i) => i.kind === mode);
    const ovToggle = mode === 'inline' ? `<span class="seg sm"><button data-ov="mean" class="${S.ov === 'mean' ? 'on' : ''}">均值 K</button><button data-ov="var" class="${S.ov === 'var' ? 'on' : ''}">變異 σ 倍數</button></span>` : '';
    const dens = pickDensity(mode), view = mode === 'inline' ? S.ov : 'mean';
    const ncol = r.groups.length * c.cips.length;
    const stack = ncol * CELLW[dens] + 150 + 540 > ($('report').clientWidth || 1200);   // table + a usable HL pane (≥ 540 px) don't fit side by side → stack
    const layers = layersOf(mode);
    const nAbnRows = r.items.filter((i) => i.kind === mode && rowAbn(i, view)).length;
    // HL list filter
    const hlAll = fs.map((f, i) => ({ f, i }));
    const hlShown = hlAll.filter(({ f }) => (S.hlf.lv === 'all' || lvOf(f) === S.hlf.lv) && (!S.hlf.group || f.cell.group === S.hlf.group));
    if (S.hl[mode] >= fs.length) S.hl[mode] = 0;
    if (hlShown.length && !hlShown.some(({ i }) => i === S.hl[mode])) S.hl[mode] = hlShown[0].i;
    el.querySelectorAll('.js-plotly-plot').forEach((p) => Plotly.purge(p));
    el.innerHTML = `${prepBanner()}
      <div class="r-head"><div><h1>BEOL ${MOD[mode]} 戰報：${esc(c.cips.join('、'))}（CIP） vs ${esc(c.baseline)}（BSL）</h1>
        <div class="kcs">${countPills(mode)}</div></div>
        <div class="meta">資料：${esc(S.file)}<br>${r.dateRange ? `期間：${d(r.dateRange[0])} ～ ${d(r.dateRange[1])}<br>` : ''}${S.grain === 'site' && S.siteLevel ? '量測點數（by Site value）' : 'wafer 數'}：${Object.entries(r.nWafer).map(([k, v]) => `${esc(k)} ${v.toLocaleString()}`).join('、')}</div></div>
      ${ctrlBar()}
      <div class="dash ${stack ? 'stack' : `has-split${S.splitW ? ' split' : ''}`}" ${!stack && S.splitW ? `style="--ovw:${S.splitW}px"` : ''}>
        <section class="pane ov"><div class="pane-h"><b>點燈表</b><span class="muted small">${its.length} item${c.groupCol ? ` × ${r.groups.length} ${esc(c.groupCol)}` : ''}${multiCip(c) ? ` × ${c.cips.length} CIP` : ''}</span><span class="spacer"></span>${ovToggle}
            ${layers.length > 1 ? `<span class="seg sm" title="列的排序：依類別（Rs、Rc、LK…）或依 BEOL metal layer（M11 layer＝Con M11、Rc V10、SPA M11、LK M11…；Via N 歸在 Metal N+1）"><button data-sortby="cat" class="${S.sortBy === 'cat' ? 'on' : ''}">依類別</button><button data-sortby="layer" class="${S.sortBy === 'layer' ? 'on' : ''}">依 layer</button></span>` : ''}
            <span class="seg sm" title="密度：自動依欄數決定；熱圖模式綠格只顯示顏色，數字在滑鼠提示"><button data-dens="auto" class="${S.dens === 'auto' ? 'on' : ''}">自動</button><button data-dens="normal" class="${S.dens === 'normal' ? 'on' : ''}">標準</button><button data-dens="compact" class="${S.dens === 'compact' ? 'on' : ''}">緊湊</button><button data-dens="heat" class="${S.dens === 'heat' ? 'on' : ''}">熱圖</button></span></div>
          ${its.length > 8 || layers.length > 2 ? `<div class="ov-f"><span class="chip ${S.rowf.abn ? 'on' : ''}" data-rabn="1">只看異常 item（${nAbnRows}）</span>${layers.length > 1 ? `<span class="lyrs"><span class="lab">層別</span>${layers.map((L) => `<span class="chip ${S.rowf.layers.includes(L) ? 'on' : ''}" data-rlayer="${esc(L)}">${esc(L)}</span>`).join('')}</span>` : ''}</div>` : ''}
          <div class="ov-body">${lightTable(mode, view, dens) || '<div class="empty" style="padding:30px">篩選後沒有 item</div>'}</div></section>
        ${stack ? '' : '<div class="splitter" id="ovSplit" title="拖曳調整左右寬度；按兩下恢復自動"></div>'}
        <section class="pane hl"><div class="pane-h"><b>異常 HL</b><span class="muted small">${fs.length ? `橘 ${fs.filter((f) => lvOf(f) === 'orange').length} · 黃 ${fs.filter((f) => lvOf(f) === 'yellow').length}` : ''}</span><span class="spacer"></span>
            ${fs.length > 6 ? `<span class="chips">${[['all', `全部 ${fs.length}`], ['orange', `橘 ${fs.filter((f) => lvOf(f) === 'orange').length}`], ['yellow', `黃 ${fs.filter((f) => lvOf(f) === 'yellow').length}`]].map(([k, l]) => `<span class="chip ${S.hlf.lv === k ? 'on' : ''}" data-hlv="${k}">${l}</span>`).join('')}</span>
              ${r.groups.length > 1 ? `<select id="hlG" class="sm"><option value="">全部 ${esc(c.groupCol)}</option>${r.groups.map((g) => `<option ${S.hlf.group === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>` : ''}` : ''}</div>
          ${fs.length ? `<div class="hl-list ${stack ? 'wide' : ''}">${hlShown.map(({ f, i }) => `<div class="hl-row ${i === S.hl[mode] ? 'on' : ''}" data-hl="${i}"><span class="pill ${lvOf(f)}">${esc(fTxt(f))}</span><b>${esc(short(f.cell.item.name))}</b>${r.groups.length > 1 ? `<span class="g">@ ${esc(f.cell.group)}</span>` : ''}${c.cips.length > 1 ? `<span class="g">${esc(f.cell.cip)}</span>` : ''}${S.kbOn ? `<span class="m">${esc(meaning(f.dx))}</span>` : ''}</div>`).join('') || '<div class="muted small" style="padding:8px">沒有符合篩選的項目</div>'}</div>
            <div class="hl-det" id="hlDet"></div>`
          : `<div class="ok-box">✔ 全部在綠燈範圍內：${MOD[mode]} 的 CIP 與 BSL match。${na.length ? `另有 ${na.length} 格無法判定。` : ''}</div>`}
        </section>
      </div>
`;
    bindCtrl(el);
    const gk = el.querySelector('[data-gokb]'); if (gk) gk.onclick = (e) => { e.preventDefault(); showTab('kb'); };
    const gp = el.querySelector('[data-goprep]'); if (gp) gp.onclick = (e) => { e.preventDefault(); showTab('prep'); };
    const ap = el.querySelector('[data-ackprep]'); if (ap) ap.onclick = (e) => { e.preventDefault(); S.prep.ack = true; renderReport(); };
    const gl = el.querySelector('[data-golink]'); if (gl) gl.onclick = () => showTab('setup');
    el.querySelectorAll('[data-ov]').forEach((b) => (b.onclick = () => { S.ov = b.dataset.ov; renderReport(); }));
    el.querySelectorAll('[data-dens]').forEach((b) => (b.onclick = () => { S.dens = b.dataset.dens; renderReport(); }));
    el.querySelectorAll('[data-sortby]').forEach((b) => (b.onclick = () => { if (S.sortBy === b.dataset.sortby) return; S.sortBy = b.dataset.sortby; App.store.set('rpt-sortby', S.sortBy); S.rowf.layers = []; S.dirty = { ...(S.dirty || {}), trend: true }; renderReport(); }));
    el.querySelectorAll('[data-rabn]').forEach((b) => (b.onclick = () => { S.rowf.abn = !S.rowf.abn; renderReport(); }));
    el.querySelectorAll('[data-rlayer]').forEach((b) => (b.onclick = () => { const L = b.dataset.rlayer; S.rowf.layers = S.rowf.layers.includes(L) ? S.rowf.layers.filter((x) => x !== L) : [...S.rowf.layers, L]; renderReport(); }));
    el.querySelectorAll('tr.cat[data-cat]').forEach((t) => (t.onclick = () => { const k = t.dataset.cat; S.collapsed.has(k) ? S.collapsed.delete(k) : S.collapsed.add(k); renderReport(); }));
    el.querySelectorAll('[data-hlv]').forEach((b) => (b.onclick = () => { S.hlf.lv = b.dataset.hlv; renderReport(); }));
    if ($('hlG')) $('hlG').onchange = (e) => { S.hlf.group = e.target.value; renderReport(); };
    el.querySelectorAll('[data-hl]').forEach((x) => (x.onclick = () => selectHL(+x.dataset.hl)));
    const hlPane = el.querySelector('.pane.hl'); if (hlPane) hlPane.classList.toggle('narrow', !stack && hlPane.clientWidth < 700);
    bindSplit(el);
    const resync = () => { if (current !== 'report') return; const hp = el.querySelector('.pane.hl'); if (hp) hp.classList.toggle('narrow', !stack && hp.clientWidth < 700); if (S.dens === 'auto' && pickDensity(mode) !== dens) renderReport(); };
    if (S._rsz) removeEventListener('resize', S._rsz);
    S._rsz = () => { clearTimeout(S._rszT); S._rszT = setTimeout(resync, 250); };
    addEventListener('resize', S._rsz);
    if (fs.length) renderHL();
  }
  function selectHL(i) {
    S.hl[S.mode] = i;
    document.querySelectorAll('#report .hl-row').forEach((x) => x.classList.toggle('on', +x.dataset.hl === i));
    const row = document.querySelector(`#report .hl-row[data-hl="${i}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
    renderHL();
  }
  function renderHL() {
    const host = $('hlDet'); if (!host) return;
    host.querySelectorAll('.js-plotly-plot').forEach((p) => Plotly.purge(p));
    const f = S.res.findings[S.mode][S.hl[S.mode]]; if (!f) { host.innerHTML = ''; return; }
    const c = f.cell, lv = S.res.lvOf(f), dx = f.dx;
    const m1 = mainFig(f, 205), m2 = partnerFig(f, 205);
    host.innerHTML = `<div class="hd-t"><span class="pill ${lv}">${LVZH[lv]} ${esc(fTxt(f))}</span><b>${esc(dx.title)}</b><span class="tag">${esc(dx.cat)}</span></div>
      <div class="nums">${numsHtml(f)}</div>
      <div class="hd-figs ${m2 ? '' : 'one'}">
        <div class="fig" data-zoom="main"><div class="ft">${esc(m1.title)}<span class="zoom">⤢ 放大</span></div><div class="plot"></div></div>
        ${m2 ? `<div class="fig" data-zoom="partner"><div class="ft">${esc(m2.title)}${m2.note ? `<span class="muted small" style="font-weight:400">${esc(m2.note)}</span>` : ''}<span class="zoom">⤢ 放大</span></div><div class="plot"></div></div>` : ''}
      </div>
      <div class="hd-txt one"><div><div class="lab">建議檢查</div><ul class="cks">${checkRows(f).map(checkLi).join('')}</ul>
        ${S.kbOn ? `<div class="mech"><span class="lab">物理機制</span>${rankCauses(f).map((r) => `<span class="mz ${r.st}">${r.st === 'yes' ? '✔ ' : r.st === 'no' ? '✘ ' : ''}${esc(r.text)}${r.note ? `<i>（${esc(r.note)}）</i>` : ''}</span>`).join('<span class="sep">·</span>') || '—'}</div>` : ''}</div></div>`;
    const rowsCk = checkRows(f);
    host.querySelectorAll('[data-ck]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); const r = rowsCk[+a.dataset.ck]; if (r && r.run) r.run(); }));
    host.querySelectorAll('.ckz').forEach((z, i) => (z.onclick = () => { const r = rowsCk[i]; if (r.tool) r.run(); else openCheckWin(f, { text: r.text, x: guessX(f, r.text) }); }));
    const plots = host.querySelectorAll('.plot');
    requestAnimationFrame(() => { plotInto(plots[0], m1.fig, true); if (m2) plotInto(plots[1], m2.fig, true); });
    host.querySelector('[data-zoom=main]').onclick = () => openCell(c.item.name, c.group, c.cip);
    if (m2) host.querySelector('[data-zoom=partner]').onclick = () => (m2.kind === 'corr' ? openCorrWin(m2.y, m2.x, c.group) : openCell(c.item.name, c.group, c.cip));
  }
  function numsHtml(f) {
    const c = f.cell, u = esc(unit(c.item.name));
    if (f.type === 'var') {
      const w = f.which === 'wiw';
      return (w ? `片內 site σ 平均：${esc(c.cip)} <b>${f4(c.wiwC)}</b> vs BSL <b>${f4(c.wiwB)}</b> ${u}` : `wafer 間 σ：${esc(c.cip)} <b>${f4(c.sd)}</b> vs BSL <b>${f4(c.bsd)}</b> ${u}`) + `　均值 ${shiftTxt(c)}（${LVZH[c.level]}燈）· N ${c.n} / ${c.bn}`;
    }
    if (c.metric === 'fold') return `${esc(c.cip)} median <b>${f4(c.median)}</b> vs BSL <b>${f4(c.bmedian)}</b> ${u}（${c.fold >= 1 ? `高 ${c.fold.toFixed(1)} 倍` : `低 ${(1 / c.fold).toFixed(1)} 倍`}）· N ${c.n} / ${c.bn}`;
    if (c.metric === 'rate') return `固定值 ${f4(c.item.target)} ${u}：${esc(c.cip)} <b>${c.failC ? `${c.failC} 片偏離` : '全部相符'}</b> vs BSL <b>${c.failB ? `${c.failB} 片偏離` : '全部相符'}</b> · N ${c.n} / ${c.bn}`;
    const p = c.bmean ? ((c.mean - c.bmean) / Math.abs(c.bmean)) * 100 : null;
    const vx = f.varOf ? `　${f.varOf.which === 'wiw' ? `片內 σ <b>${f4(c.wiwC)}</b> vs BSL <b>${f4(c.wiwB)}</b>` : `wafer 間 σ <b>${f4(c.sd)}</b> vs BSL <b>${f4(c.bsd)}</b>`}` : '';
    return `${esc(c.cip)} mean <b>${f4(c.mean)}</b> vs BSL <b>${f4(c.bmean)}</b> ${u}${p != null ? `（${Math.abs(p) >= 1000 ? `×${(1 + p / 100).toPrecision(3)}` : `${p >= 0 ? '+' : ''}${p.toFixed(1)}%`}）` : ''} · N ${c.n} / ${c.bn}${c.low ? ' · ⚠ CIP 少於 5 片' : ''}${vx}`;
  }
  function findingCard(f) {
    const lv = S.res.lvOf(f), dx = f.dx;
    return `<div class="find ${lv}">
      <h4><span class="pill ${lv}">${LVZH[lv]} ${esc(fTxt(f))}</span>${esc(dx.title)}<span class="tag">${esc(dx.cat)}</span></h4>
      <div class="nums">${numsHtml(f)}</div>
      <div class="vd">${esc(dx.verdict)}</div>
      <div><div class="lab">建議檢查</div><ul class="cks static">${checkRows(f).map((r) => `<li class="ck ${r.st}"><span class="ci">${CKI[r.st] || '·'}</span>${esc(r.text)}${r.note ? `<span class="cn">${esc(r.note)}</span>` : ''}</li>`).join('')}</ul>
      ${S.kbOn ? `<div class="mech"><span class="lab">物理機制</span>${rankCauses(f).map((r) => `<span class="mz ${r.st}">${r.st === 'yes' ? '✔ ' : r.st === 'no' ? '✘ ' : ''}${esc(r.text)}${r.note ? `<i>（${esc(r.note)}）</i>` : ''}</span>`).join('<span class="sep">·</span>')}</div>` : ''}
    </div>`;
  }



  // ================================================================ guided checks: what each suggested check needs, and the one click that runs it
  const CK = { ok: '✔', need: '○', ext: '◇', nav: '➜' };
  /** v2.8: one row per suggested check — status + evidence note + 🔍 that opens the check window (or tool window) */
  /** KB off: checks are the items the data can cross-check — same-layer／adjacent inline, WAT, yield, tool（no physics text） */
  function dataChecks(f) {
    const c = f.cell, it = c.item, L = RU.layer(it.name) || '', out = [];
    const same = (f.rel || []).filter((r) => r.item), adj = (f.xrel || []).filter((r) => r.item);
    const byK = (a, b) => Math.abs(b.k ?? 0) - Math.abs(a.k ?? 0);
    if (it.kind === 'wat') {
      same.forEach((r) => out.push(`同層 ${short(r.item.name)}`));
      // expected same-layer inline categories (from the item's pairs: Rs → THK + CD, Rc → via CD …) that the data does not carry → named as 缺資料 rows
      const have = new Set(same.map((r) => r.item.cat === 'vcd' ? 'cd' : r.item.cat)), pairs = (RU.byId(it.cat).pairs || []).map((p) => (p.cat === 'vcd' ? 'cd' : p.cat));
      for (const pc of [...new Set(pairs)]) if (!have.has(pc)) out.push(`${L || '同層'} ${pc === 'cd' ? (/^T?V/i.test(L) ? 'via CD' : 'metal CD') : pc === 'thk' ? 'THK' : pc.toUpperCase()}`);
      if (!same.length && !pairs.length) out.push(`${L || '同層'} CD／THK`);
      // 鄰層 inline (cross-layer mechanisms) belong to the knowledge base → only listed when it is on
    } else if (it.kind === 'inline') {
      same.forEach((r) => out.push(`同層 ${short(r.item.name)}`));
      if (!same.length) out.push(`${L || '同層'} WAT`);
    } else {
      same.forEach((r) => out.push(`WAT ${short(r.item.name)}`));
      if (!same.length && hasKind('wat')) out.push('同組 WAT 戰報');
    }
    if (it.kind === 'wat' && hasKind('yield')) out.push('同組 yield／bin');
    out.push('機台／chamber');
    return out;
  }
  function checkRows(f) {
    const list = S.kbOn ? f.dx.checks : dataChecks(f);
    return list.map((text, i) => {
      const h = checkHint(f, text);
      const isTool = /機台|chamber|tool|commonality|履歷|eqp|分流|matching/i.test(text);
      const x = isTool ? '' : guessX(f, text);
      let note = h.note || '', st = h.kind;
      if (!isTool && x) {
        // does this item explain THIS shift? needs both: the item itself shifted in the CIP, and wafer-level correlation
        const rel0 = [...(f.rel || []), ...(f.xrel || [])].find((q) => q.item.name === x);
        const cx = S.res.cells[x]?.[f.cell.group]?.[f.cell.cip];
        if (cx && cx.level === 'na') { const nm0 = S.kbOn || !new RegExp(`${short(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`).test(text) ? short(x) + ' ' : ''; return { text, st: 'need', note: `${nm0}${cx.reason || '無資料'}`, run: () => openCheckWin(f, { text, x }), i, tool: false }; }   // v3.2: grey cell → ○, never ✔
        const r = rel0 && rel0.r != null ? rel0.r : f.cell.item.metric === 'rate' ? null : quickR(f.cell.item.name, x, f.cell.group);
        const rel = rel0 ? { ...rel0, r } : { item: itemOf(x) || { name: x, cat: 'other' }, k: cx?.k ?? null, r, sign: 0 };
        const dirS = Math.sign(f.cell.dir ?? f.cell.k) || 1, rs = RU.relOf(rel, dirS);
        const rTxt = '';   // v3.0: r stays internal
        const nm = S.kbOn || !new RegExp(`\\b${short(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`).test(text) ? short(x) + ' ' : '';   // KB off: the row already names the item
        if (rs === 'strong') { st = 'ok'; note = `${nm}${cx ? shiftTxt(cx) : ''}${rTxt ? `，${rTxt}` : ''} 有關聯`; }
        else if (rs === 'weak') { st = 'weak'; note = `${nm}${cx ? shiftTxt(cx) : ''}${rTxt ? `，${rTxt}` : ''} 關聯弱`; }
        else if (rs === 'opp') { st = 'weak'; note = `${nm}${cx ? shiftTxt(cx) : ''}${rTxt ? `，${rTxt}` : ''} 反向`; }
        else if (rs === 'flat') { st = 'no'; note = `${nm}${cx ? shiftTxt(cx) : ''} 未偏移`; }
        else { st = 'ok'; note = `${nm}${cx ? shiftTxt(cx) : ''}${rTxt ? `，${rTxt}` : ''}`; }
      } else if (isTool) {
        const fs = factors(f); st = fs.length ? (fs.some((q) => q.hit) ? 'ok' : fs.offOnly || fs.every((q) => q.confound) ? 'need' : 'no') : 'need';
      } else if (h.kind !== 'nav') { st = 'need'; note = /需要 by site|沒有/.test(note) ? note : '缺資料 → 匯入補進'; }
      const runTool = () => { const fs = factors(f); if (fs.length) openToolWin(f.cell.item.name, f.cell.group, f.cell.cip, fs[0].col); else { App.toast('資料中沒有機台／chamber 欄位，請先連結機台履歷', 'err'); $('file2').click(); } };
      const run = isTool ? runTool : h.kind === 'nav' ? h.run : () => openCheckWin(f, { text, x });
      return { text, st, note, run, i, tool: isTool };
    });
  }
  const CKI = { ok: '✔', weak: '△', no: '✘', need: '○', nav: '➜', ext: '◇' };
  const checkLi = (r) => `<li class="ck ${r.st}" title="${esc({ ok: '已自動比對：有關聯', weak: '已自動比對：弱關聯', no: '已自動比對：關聯性不大', need: '缺資料：點一下匯入補進', nav: '切到其他模組', ext: '系統外確認' }[r.st] || '')}"><span class="ci">${CKI[r.st] || '·'}</span><a href="#" data-ck="${r.i}">${esc(r.text)}</a>${r.note ? `<span class="cn">${esc(r.note)}</span>` : ''}<span class="ckz" title="${r.tool ? '開啟機台分析' : '開啟檢查視窗：相關圖、共振 trend、匯入資料'}">🔍</span></li>`;
  function checkHint(f, text) {
    const c = f.cell, it = c.item, g = c.group, cip = c.cip, L = RU.layer(it.name);
    const t = String(text);
    const h = (kind, action, run, note) => ({ kind, icon: CK[kind], action, run, note });
    // inline dimension / thickness of the same layer
    if (/\b(CD|THK|ADI|AEI|depth|厚度|線寬|space)\b/i.test(t) || /CD（|THK|trench CD|via CD/.test(t)) {
      const wantThk = /THK|厚度|depth/i.test(t), wantVia = /via/i.test(t);
      const cand = S.res.items.filter((x) => x.kind === 'inline' && (!L || RU.layer(x.name) === L) && (wantThk ? x.cat === 'thk' : wantVia ? x.cat === 'vcd' : x.cat === 'cd' || x.cat === 'vcd'));
      if (cand.length) {
        const x = cand[0], cell = S.res.cells[x.name]?.[g]?.[cip];
        if (it.kind === 'inline') return h('ok', '看 trend', () => openCell(x.name, g, cip), cell ? `${short(x.name)} ${shiftTxt(cell)}` : '');
        return h('ok', `看 ${short(x.name)} 相關`, () => openCorrWin(it.name, x.name, g), cell ? `${short(x.name)} ${shiftTxt(cell)}` : '');
      }
      if (it.kind === 'inline') return h('ext');
      return h('need', '連結 inline 資料', () => $('file2').click(), `資料中沒有 ${L || '該層'} 的 ${wantThk ? 'THK' : 'CD'}`);
    }
    // tool / chamber / commonality
    if (/機台|chamber|tool|commonality|履歷|eqp|分流|matching/i.test(t)) {
      const fs = factors(f);
      if (fs.length) { const top = fs[0]; return h('ok', '機台分析', () => openToolWin(it.name, g, cip, top.col), top.hit ? `疑似 ${short(top.col)} = ${top.worst.v}${top.layerRel === 'off' ? `（${top.colLayer} 層機台，非本層）` : ''}` : fs.offOnly ? `已掃 ${fs.map((q) => short(q.col)).join('、')}（非本層），無集中；本層${fs.itemLayer ? ` ${fs.itemLayer}` : ''} 機台資料未提供 → 連結機台履歷` : fs.every((q) => q.confound) ? '' : `已掃 ${fs.length} 個欄位，沒有明顯 bad tool`); }
      return h('need', '連結機台履歷', () => $('file2').click(), '資料中沒有機台／chamber 欄位');
    }
    // other modules
    if (/WAT 戰報|同組 WAT|同層 Rs|Rs／LK／Rc|LK／VBD|LK／SPA|Rc（contact）|同 die Vt/.test(t)) return hasKind('wat') ? h('nav', '切到 WAT', () => setMode('wat')) : h('need', '連結 WAT 資料', () => $('file2').click());
    if (/CP bin|bin 分布|良率/.test(t)) return hasKind('yield') ? h('nav', '切到 Yield', () => setMode('yield')) : h('need', '連結 CP／yield 資料', () => $('file2').click());
    if (/徑向|edge|center|wafer map|空間特徵|方位/i.test(t)) return hasRadial(it.name) ? h('ok', '看徑向分布', () => openCell(it.name, g, cip)) : h('ext', '', null, '需要 by site 資料');
    if (/inline 數據|inline 對照|相關製程/.test(t)) return S.res.items.some((x) => x.kind === 'inline') ? h('nav', '切到 Inline', () => setMode('inline')) : h('need', '連結 inline 資料', () => $('file2').click());
    return h('ext');   // SEM / TEM / recipe / log — outside this tool
  }

  // ================================================================ tool analysis window: run rate per level + box plot, any column or combination of columns
  /** datetime column that belongs to the picked step column (e.g. "M12_ECP Time" for "M12_ECP Tool"), else the report date */
  function stepTimeCol(colName) {
    const stem = colName.replace(/\s*(tool|eqp|equip|chamber|ch|machine|機台|腔)\s*$/i, '').replace(/[_\s-]+$/, '');
    const dt = S.ds.columns.filter((c) => c.type === 'datetime');
    return (stem && dt.find((c) => c.name.startsWith(stem)))?.name || S.cfg.dateCol || null;
  }
  const weekStart = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
  function openToolWin(item, group, cip, col) {
    const cell = S.res.cells[item]?.[group]?.[cip]; if (!cell) return;
    const cols = E.factorColumns(S.ds, S.cfg).map((c) => c.name);
    if (!cols.length) { App.toast('資料中沒有機台／chamber 等類別欄；請先連結機台履歷', 'err'); return; }
    const at = S.res.groups.length > 1 ? ` @ ${esc(group)}` : '';
    const key = `tool|${item}|${group}|${cip}`;
    const sel = new Set([col && cols.includes(col) ? col : cols[0]]);
    let scope = 'group';   // time view: this group only / all groups
    openWin(key, `機台分析：${esc(short(item))}${at} <span class="pill ${cell.level}">${esc(cip)} ${esc(shiftTxt(cell))}</span>`, (b) => {
      const draw = () => {
        const picked = cols.filter((c) => sel.has(c));
        const r = S.res, c = S.cfg, th = r.th;
        const rowsG = (c.groupCol ? S.ds.rows.filter((x) => E.cat(x[c.groupCol]) === group) : S.ds.rows).filter((x) => num(x[item]) != null);
        const cRows = rowsG.filter((x) => r.cOf(x) === cip), bRows = rowsG.filter((x) => r.cOf(x) === c.baseline);
        const keyFn = (x) => { const parts = picked.map((p) => (x[p] == null || x[p] === '' ? null : E.cat(x[p]))); return parts.some((v) => v == null) ? null : parts.join(' × '); };
        const st = E.factorLevels(cRows, bRows, item, cell, keyFn);
        const sgn = cell.dir >= 0 ? -1 : 1;
        const lvs = st.levels.slice().sort((a, b2) => (a.k == null) - (b2.k == null) || sgn * ((a.k ?? 0) - (b2.k ?? 0)) || E.natCmp(a.v, b2.v));   // worst level first
        const lvOf = (k) => (k == null ? 'na' : Math.abs(k) <= th.kG ? 'green' : Math.abs(k) <= th.kO ? 'yellow' : 'orange');
        const LVC = { green: '#1e8e4e', yellow: '#a86b00', orange: '#d4580f', na: '#98a2b3' };
        const tcol = stepTimeCol(picked[0]);
        const allBad = st.tested.length >= 2 && st.tested.every((l) => l.nB > 0 && l.k != null && Math.abs(l.k) > th.kO && Math.sign(l.k) === Math.sign(cell.k ?? cell.dir));
        const isHit = st.tested.length >= 2 && st.spread >= 0.5 && st.spread >= 0.2 * Math.abs(cell.k ?? 0) && st.p < 0.1;
        const verdict = st.tested.length < 2 ? '可比較的 level 少於 2 個（每個需 ≥ 3 片）' : allBad ? `${st.tested.length}/${st.tested.length} 台皆偏（非 tool-specific）→ 查上游製程` : isHit ? `${st.worst.v} ${fmtK(st.worst.k)}（CIP ${Math.round(st.worst.shareC * 100)}% 走 ${st.worst.v}），level 間差 ${st.spread.toFixed(1)}σ → 先查這台` : `各 level 差 ${st.spread.toFixed(1)}σ，偏移不集中在單一機台`;
        const mixed = st.levels.some((l) => l.n && !l.nB) || st.levels.some((l) => l.nB && !l.n);
        const small = lvs.filter((l) => l.n > 0 && l.n < 30).length;
        const hitLv = isHit ? st.worst.v : null;
        b.innerHTML = `<div class="tw-ctrl"><span class="lab">分組欄</span><span class="chips">${cols.map((x) => `<span class="chip ${sel.has(x) ? 'on' : ''}" data-tc="${esc(x)}">${esc(short(x))}</span>`).join('')}</span></div>
          <div class="tw-v ${isHit ? 'hit' : allBad ? 'warn' : ''}"><b>${esc(verdict)}</b>${mixed ? '　⚠ 部分 level 只在單一條件出現' : ''}${small ? `　<span class="muted">（${small} 個 level 的 CIP 少於 30 片，K 參考即可）</span>` : ''}</div>
          <div class="tw-top">
            <div><div class="ft">Run 貨比例</div><div class="plot" id="twRate"></div></div>
            <div><div class="ft">每週 run 貨<span class="spacer"></span>${c.groupCol ? `<span class="seg sm"><button data-sc="group" class="${scope === 'group' ? 'on' : ''}">只看 ${esc(group)}</button><button data-sc="all" class="${scope === 'all' ? 'on' : ''}">全部 wafer</button></span>` : ''}</div><div class="plot" id="twWeek"></div></div>
          </div>
          <div class="tw-bot"><div class="ft">${esc(short(item))} 依 ${esc(picked.map(short).join(' × '))} </div><div class="plot" id="twBox"></div></div>`;
        b.querySelectorAll('[data-tc]').forEach((x) => (x.onclick = () => { const n = x.dataset.tc; if (sel.has(n)) { if (sel.size > 1) sel.delete(n); } else sel.add(n); draw(); }));
        b.querySelectorAll('[data-sc]').forEach((x) => (x.onclick = () => { scope = x.dataset.sc; draw(); }));
        const col0 = cipColor(cip);
        // --- run-rate (% only, counts on hover)
        Plotly.newPlot(b.querySelector('#twRate'), [
          { type: 'bar', name: `BSL ${c.baseline}`, x: lvs.map((l) => l.v), y: lvs.map((l) => l.shareB * 100), marker: { color: condColor(c.baseline) }, meta: { cond: c.baseline, role: 'bar' }, text: lvs.map((l) => `${Math.round(l.shareB * 100)}%`), textposition: 'outside', textfont: { size: 10 }, customdata: lvs.map((l) => l.nB), hovertemplate: '%{x}<br>%{y:.0f}%（%{customdata} 片）<extra>BSL</extra>' },
          { type: 'bar', name: cip, x: lvs.map((l) => l.v), y: lvs.map((l) => l.shareC * 100), marker: { color: col0 }, meta: { cond: cip, role: 'bar' }, text: lvs.map((l) => `${Math.round(l.shareC * 100)}%`), textposition: 'outside', textfont: { size: 10 }, customdata: lvs.map((l) => l.n), hovertemplate: `%{x}<br>%{y:.0f}%（%{customdata} 片）<extra>${esc(cip)}</extra>` },
        ], { ...baseLayout(200), barmode: 'group', xaxis: { ...baseLayout(0).xaxis, categoryorder: 'array', categoryarray: lvs.map((l) => l.v) }, yaxis: { ...baseLayout(0).yaxis, title: { text: '% of wafer', font: { size: 10 } }, range: [0, 118], showgrid: false }, margin: { l: 40, r: 8, t: 8, b: 40 }, legend: { orientation: 'h', x: 0, y: 1.12, font: { size: 10 } } }, { ...CFG, displayModeBar: false });
        // --- weekly run-rate: stacked counts per level, all conditions in scope
        const wk = b.querySelector('#twWeek');
        if (tcol) {
          const rowsT = (scope === 'all' || !c.groupCol ? S.ds.rows : S.ds.rows.filter((x) => E.cat(x[c.groupCol]) === group)).filter((x) => x[tcol] instanceof Date && keyFn(x) != null);
          const weeks = new Map(), lvSet = new Set();
          for (const x of rowsT) { const w = weekStart(x[tcol]).getTime(), k = keyFn(x); lvSet.add(k); if (!weeks.has(w)) weeks.set(w, new Map()); weeks.get(w).set(k, (weeks.get(w).get(k) || 0) + 1); }
          const ws = [...weeks.keys()].sort((a, b2) => a - b2), lvAll = [...lvSet].sort(E.natCmp);
          const PAL = ['#4c78a8', '#72b7b2', '#9d755d', '#8b6fc9', '#54a24b', '#bab0ac', '#79706e', '#1f77b4', '#17becf', '#6b8e23'];
          const colOf = (k, i) => (k === hitLv ? '#d4580f' : PAL[i % PAL.length]);
          const tr = lvAll.map((k, i) => ({ type: 'bar', name: k, x: ws.map((w) => new Date(w)), y: ws.map((w) => weeks.get(w).get(k) || 0), marker: { color: colOf(k, i) }, hovertemplate: `%{x|%Y-%m-%d} 週<br>${esc(k)}：%{y} 片<extra></extra>` }));
          const cT = rowsT.filter((x) => r.cOf(x) === cip).map((x) => x[tcol].getTime());
          const LW = { ...baseLayout(200), barmode: 'stack', margin: { l: 40, r: 8, t: 8, b: 40 }, legend: { orientation: 'h', x: 0, y: 1.12, font: { size: 10 } }, xaxis: { ...baseLayout(0).xaxis, type: 'date', tickformat: '%m/%d' }, yaxis: { ...baseLayout(0).yaxis, title: { text: '片數／週', font: { size: 10 } } } };
          if (cT.length) LW.shapes = [{ type: 'rect', xref: 'x', yref: 'paper', x0: weekStart(new Date(Math.min(...cT))), x1: new Date(weekStart(new Date(Math.max(...cT))).getTime() + 7 * 864e5), y0: 0, y1: 1, fillcolor: col0, opacity: 0.08, line: { width: 0 }, layer: 'below' }];
          Plotly.newPlot(wk, tr, LW, { ...CFG, displayModeBar: false });
        } else wk.innerHTML = '<div class="empty" style="padding:30px">沒有時間欄位，無法畫每週 run 貨</div>';
        // --- box plot with K annotations per level and n under the tick labels
        const traces = [];
        for (const [cd, rr] of [[c.baseline, bRows], [cip, cRows]]) {
          const xs = [], ys = [], colr = condColor(cd);
          rr.forEach((x) => { const k = keyFn(x); if (k != null) { xs.push(k); ys.push(x[item]); } });
          traces.push(tag({ type: 'box', name: cd === c.baseline ? `BSL ${cd}` : cd, x: xs, y: ys, marker: { color: colr, size: 3 }, line: { color: colr }, fillcolor: colr + '33', boxpoints: 'all', jitter: 0.5, pointpos: 0, boxmean: true, hoverinfo: 'y+name' }, cd, 'box'));
        }
        const L = baseLayout(420); L.boxmode = 'group'; L.xaxis.categoryorder = 'array'; L.xaxis.categoryarray = lvs.map((l) => l.v);
        L.xaxis.tickvals = lvs.map((l) => l.v); L.xaxis.ticktext = lvs.map((l) => `${l.v}<br><span style="font-size:10px;color:${l.n && l.n < 30 ? '#b0b7c3' : '#667085'}">n ${l.nB} / ${l.n}</span>`);
        L.yaxis.title = axTitle(item, isLog(item) ? '，log' : ''); if (isLog(item)) L.yaxis.type = 'log'; L.margin = { l: 50, r: 8, t: 34, b: 48 };
        L.legend = { orientation: 'h', x: 0, y: 1.1, font: { size: 10.5 } };
        // K label just above each CIP box (upper whisker), not on a fixed line
        const top = (v) => { const a = cRows.filter((x) => keyFn(x) === v).map((x) => x[item]).sort((p, q) => p - q); if (!a.length) return null; const q1 = a[Math.floor(a.length * 0.25)], q3 = a[Math.floor(a.length * 0.75)]; const hi = q3 + 1.5 * (q3 - q1); return Math.max(...a.filter((y) => y <= hi)); };
        L.annotations = lvs.filter((l) => l.k != null).map((l) => ({ x: l.v, y: isLog(item) ? Math.log10(top(l.v)) : top(l.v), xshift: 16, yshift: 6, yanchor: 'bottom', showarrow: false, text: `<b>${fmtK(l.k)}</b>`, font: { size: 11.5, color: LVC[lvOf(l.k)], family: 'Consolas, monospace' }, bgcolor: 'rgba(255,255,255,.9)', bordercolor: LVC[lvOf(l.k)], borderwidth: 1, borderpad: 2 }));
        if (cell.bmean != null && cell.bsd > 0 && !isLog(item)) L.shapes = [{ type: 'rect', xref: 'paper', x0: 0, x1: 1, y0: cell.bmean - cell.bsd, y1: cell.bmean + cell.bsd, fillcolor: '#e9edf2', opacity: 0.6, line: { width: 0 }, layer: 'below' }, { type: 'line', xref: 'paper', x0: 0, x1: 1, y0: cell.bmean, y1: cell.bmean, line: { color: '#6b7684', width: 1.2, dash: 'dash' } }];
        delete L.height; L.autosize = true;
        Plotly.newPlot(b.querySelector('#twBox'), traces, L, { ...CFG, displayModeBar: false }).then(bindHi);
      };
      draw();
    }, { wide: true });
  }

  // ================================================================ commonality: categorical factor scan
  const factorCache = new Map();
  function factors(f) {
    const c = f.cell, key = `${S.res === factorCache.res ? '' : 'x'}${c.item.name}|${c.group}|${c.cip}`;
    if (factorCache.res !== S.res) { factorCache.clear(); factorCache.res = S.res; }
    if (!factorCache.has(key)) factorCache.set(key, E.scanFactors(S.ds, S.cfg, c.item.name, c.group, c.cip, c));
    return factorCache.get(key);
  }
  /** evidence tag of one cause sentence (keyword map; fab rules only need to use the same words) */
  const CAUSE_EV = [
    [/via\s*cd|底部接觸/i, 'vcd'],
    [/cd|線寬|space|間距|trim|litho|dose|focus|etch bias|hardmask|開口/i, 'cd'],
    [/下層寬線|stress-induced|unlanded/i, 'xcd'],
    [/topography|繼承|跨層|下層 dishing/i, 'xlayer'],
    [/厚度|thk|cmp|過拋|dishing|erosion|研磨|trench 深|深度|研磨不足/i, 'thk'],
    [/機台|chamber|pad|slurry|電鍍|ecp|pvd|recipe|matching|mismatch|壽命|life/i, 'tool'],
  ];
  const causeTag = (txt, viaItem) => { for (const [rx, t] of CAUSE_EV) if (rx.test(txt)) return t === 'cd' && viaItem ? 'vcd' : t; return 'ext'; };
  /**
   * Rank causes by evidence (v2.7): yes = data supports, no = data exists and contradicts (greyed), na = no data／outside the tool.
   * Order: yes → na → no; original knowledge-base order kept within a tier.
   */
  function rankCauses(f) {
    const c = f.cell, it = c.item, dx = f.dx, dir = Math.sign(c.dir ?? c.k) || 1, viaItem = /^v/i.test(RU.layer(it.name) || '') || it.cat === 'rc';
    const ev = {};
    const judge = (rs) => { if (!rs.length) return null; const by = (st) => rs.filter((r) => RU.relOf(r, dir) === st).sort((a, b) => Math.abs(b.k) - Math.abs(a.k))[0];
      const st = by('strong'); if (st) return { st: 'yes', note: RU.relTxt(st) };
      const wk = by('weak'); if (wk) return { st: 'na', note: `${RU.relTxt(wk)} 關聯弱` };
      const op = by('opp'); if (op) return { st: 'no', note: `${RU.relTxt(op, false)} 反向` };
      const fl = by('flat'); return fl ? { st: 'no', note: `${short(fl.item.name)} 未偏移` } : null; };
    const rel = (f.rel || []).filter((r) => r.k != null);
    if (it.kind === 'wat') {
      ev.cd = judge(rel.filter((r) => r.item.cat === 'cd')); ev.vcd = judge(rel.filter((r) => r.item.cat === 'vcd'));
      if (!ev.vcd && ev.cd) ev.vcd = ev.cd; if (!ev.cd && ev.vcd) ev.cd = ev.vcd;
      ev.thk = judge(rel.filter((r) => r.item.cat === 'thk'));
      const xr = (f.xrel || []).filter((r) => r.k != null);
      ev.xlayer = judge(xr.filter((r) => r.item.cat !== 'cd')); ev.xcd = judge(xr.filter((r) => r.item.cat === 'cd'));
    }
    // inline items: the same-layer WAT reaction does not discriminate between dimensional causes → only tool evidence is used
    try { const fs = factors(f); if (fs.length) { const hit = fs.find((x) => x.hit); ev.tool = hit ? { st: 'yes', note: `${short(hit.col)}：${hit.worst.v}` } : fs.every((x) => x.confound) ? null : { st: 'no', note: '機台無集中' }; } } catch (e) { /* no tool columns */ }
    const rows = dx.causes.map((text, i) => { const tag = causeTag(text, viaItem), e = ev[tag]; return { text, tag, st: e ? e.st : 'na', note: e ? e.note : '', i }; });
    const ord = { yes: 0, na: 1, no: 2 };
    return rows.sort((a, b) => ord[a.st] - ord[b.st] || a.i - b.i);
  }
  const causeLi = (r) => `<li class="cz ${r.st}" title="${r.st === 'yes' ? '資料支持：' + esc(r.note) : r.st === 'no' ? '資料不支持：' + esc(r.note) : '無資料可比對'}">${r.st === 'yes' ? '<span class="ci">✔</span>' : r.st === 'no' ? '<span class="ci">✘</span>' : '<span class="ci">·</span>'}${esc(r.text)}${r.note ? `<span class="cn">${esc(r.note)}</span>` : ''}</li>`;
  const causeTxt = (f) => (!S.kbOn ? [] : rankCauses(f).map((r) => r.st === 'yes' ? `${r.text}（✔ ${r.note}）` : r.st === 'no' ? `${r.text}（✘ ${r.note}）` : r.text));
  const fmtP = (p) => (p == null ? '—' : p < 0.001 ? '<0.001' : p.toFixed(3));
  /** quick Pearson r of two items within a group (no plotting) */
  function quickR(y, x, group) {
    const rows = (S.res.byG.get(group) || S.ds.rows).filter((q) => num(q[y]) != null && num(q[x]) != null);
    if (rows.length < 4) return null;
    const ly = isLog(y), lx = isLog(x);
    const f = App.statsLib.linreg(rows.map((q) => (lx ? Math.log10(q[x]) : q[x])), rows.map((q) => (ly ? Math.log10(q[y]) : q[y])));
    return f.r ?? null;
  }
  /** tool cross-check conclusion (HL strip, PPT, summary text). Statistics stay inside; wording is what an engineer says. */
  function factorVerdict(f) {
    const fs = factors(f); if (!fs.length) return '';
    const c = f.cell, th = S.res.th, hits = fs.filter((x) => x.hit), conf = fs.filter((x) => x.confound);
    if (hits.length) { const t = hits[0]; return `${short(t.col)}：${t.worst.v} ${fmtK(t.worst.k)}（CIP ${Math.round(t.worst.shareC * 100)}% 走 ${t.worst.v}${t.layerRel === 'off' ? `；${t.colLayer} 層機台，非本層` : ''}）${hits.length > 1 ? `；${hits.slice(1).map((x) => short(x.col)).join('、')} 亦有差異` : ''}`; }
    if (fs.offOnly) return `已掃 ${fs.map((x) => short(x.col)).join('、')}（非本層）無集中；本層${fs.itemLayer ? ` ${fs.itemLayer}` : ''} 機台資料未提供`;
    const top = fs.find((x) => !x.confound && x.tested.length >= 2);
    if (top && top.tested.every((l) => l.nB > 0 && l.k != null && Math.abs(l.k) > th.kO && Math.sign(l.k) === Math.sign(c.k ?? c.dir))) return `${short(top.col)} ${top.tested.length}/${top.tested.length} 台皆偏（非 tool-specific）→ 查上游製程`;
    if (conf.length && conf.length === fs.length) return '';   // v3.8: CIP-only tools (cross-fab case) — no comment, the row is just the route to the tool window
    return `${fs.length} 個機台欄皆無集中`;
  }
  /** cross-check cards: inline ↔ WAT, tool, yield — one line each, three states (ok 對上／warn 部分或反向／no 未對上／need 缺資料), click opens the chart */
  function crossChecks(f) {
    const c = f.cell, it = c.item, g = c.group, cip = c.cip, out = [];
    const card = (label, state, text, run) => out.push({ label, state, icon: { ok: '✔', warn: '△', no: '✘', need: '○' }[state], text, run });
    if (it.kind === 'wat') {
      const dirS = Math.sign(c.dir ?? c.k) || 1;
      const grp = (arr) => { const o = { strong: [], weak: [], flat: [], opp: [], none: [] }; for (const r of arr || []) o[RU.relOf(r, dirS)].push(r); return o; };
      const rel = (f.rel || []).filter((r) => r.k != null), same = grp(rel);
      const txt = (a) => a.map((r) => RU.relTxt(r)).join('、');
      if (rel.length) {
        if (same.strong.length) card('Inline', 'ok', `${txt(same.strong)} 有關聯`, () => openCheckWin(f, { x: same.strong[0].item.name }));
        else if (same.weak.length) card('Inline', 'warn', `${txt(same.weak)} 關聯弱`, () => openCheckWin(f, { x: same.weak[0].item.name }));
        else if (same.opp.length) card('Inline', 'warn', `${txt(same.opp)} 反向`, () => openCheckWin(f, { x: same.opp[0].item.name }));
        else card('Inline', 'no', `${same.flat.map((r) => RU.relTxt(r, false)).join('、')} 未偏移`, () => openCheckWin(f, { x: same.flat[0].item.name }));
      } else card('Inline', 'need', `無 ${RU.layer(it.name) || '同層'} CD／THK`, () => openCheckWin(f, {}));
      // adjacent-layer card (only when such inline data exists); wording stays at what the data shows — the mechanism lives in the tooltip
      const xr = (f.xrel || []).filter((r) => r.k != null);
      if (xr.length) {
        const x = grp(xr), pick = (a) => a.sort((p, q) => Math.abs(q.k) - Math.abs(p.k))[0];
        if (x.strong.length) card('鄰層', same.strong.length ? 'warn' : 'ok', `${txt(x.strong)} 有關聯${same.strong.length ? '（疊加）' : ''}`, () => openCheckWin(f, { x: pick(x.strong).item.name }));
        else if (x.weak.length) card('鄰層', 'warn', `${txt(x.weak)} 關聯弱`, () => openCheckWin(f, { x: pick(x.weak).item.name }));
        else card('鄰層', 'no', `${xr.slice(0, 2).map((r) => RU.relTxt(r, false)).join('、')}${xr.length > 2 ? '…' : ''} 未偏移`, () => openCheckWin(f, { x: xr[0].item.name }));
      }
    }
    if (it.kind === 'inline') {
      const rel = (f.rel || []).filter((r) => r.cell && r.cell.level !== 'na');
      if (rel.length) { const hit = rel.filter((r) => isAbnL(r.cell.level)); card('WAT', hit.length ? 'ok' : 'no', hit.length ? `${hit.map((r) => `${short(r.item.name)} ${shiftTxt(r.cell)}`).join('、')}` : `${rel.map((r) => short(r.item.name)).join('、')} 未亮燈`, () => openCorrWin(rel[0].item.name, it.name, g)); }
      else card('WAT', 'need', `無 ${RU.layer(it.name) || '同層'} WAT`, () => $('file2').click());
    }
    if (it.kind === 'yield') {
      const rel = f.rel || [];
      if (rel.length) card('WAT', 'ok', rel.map((r) => `${short(r.item.name)} ${r.cell.text}`).join('、'), () => openCorrWin(rel[0].item.name, it.name, g));
      else card('WAT', hasKind('wat') ? 'no' : 'need', hasKind('wat') ? '同組 WAT 未亮燈' : '無 WAT 資料', hasKind('wat') ? () => setMode('wat') : () => $('file2').click());
    }
    const fs = factors(f);
    if (fs.length) { const hit = fs.find((x) => x.hit); const v = factorVerdict(f); card('機台', hit ? 'ok' : /皆偏/.test(v) ? 'warn' : fs.every((x) => x.confound) ? 'warn' : 'no', v, () => openToolWin(it.name, g, cip, (hit || fs[0]).col)); }
    else card('機台', 'need', '無機台／chamber 欄', () => $('file2').click());
    if (it.kind === 'wat' && hasKind('yield')) {
      const ys = S.res.items.filter((x) => x.kind === 'yield').map((x) => ({ item: x, cell: S.res.cells[x.name]?.[g]?.[cip] })).filter((r) => r.cell && r.cell.level !== 'na');
      const hit = ys.filter((r) => isAbnL(r.cell.level));
      if (ys.length) card('Yield', hit.length ? 'ok' : 'no', hit.length ? hit.map((r) => `${short(r.item.name)} ${shiftTxt(r.cell)}`).join('、') : 'yield／bin 未亮燈', () => openCorrWin(it.name, (hit[0] || ys[0]).item.name, g));
    }
    return out;
  }
  // ================================================================ floating windows (non-modal, draggable, resizable, many at once)
  const WM = { z: 200, n: 0, wins: new Map() };
  function front(el) { el.style.zIndex = ++WM.z; }
  function openWin(key, title, build, opts = {}) {
    if (WM.wins.has(key)) { const w = WM.wins.get(key); front(w); w.classList.add('flash'); setTimeout(() => w.classList.remove('flash'), 400); return w; }
    const el = document.createElement('div'); el.className = 'fwin';
    // tile: 1st window left, 2nd right, 3rd/4th the same slightly lower … so two charts can be compared side by side
    const slot = WM.n++ % 6, half = innerWidth >= 1200;
    const w = opts.wide ? Math.min(1180, innerWidth - 40) : half ? Math.min(820, Math.floor(innerWidth / 2) - 24) : Math.min(1000, innerWidth - 40), h = Math.min(opts.wide ? 640 : 560, innerHeight - 110);
    el.style.left = `${opts.wide ? Math.max(12, (innerWidth - w) / 2) : half ? 12 + (slot % 2) * Math.floor(innerWidth / 2) + Math.floor(slot / 2) * 26 : 20 + slot * 26}px`;
    el.style.top = `${70 + Math.floor(slot / 2) * 34}px`;
    el.style.width = `${w}px`; el.style.height = `${h}px`;
    el.innerHTML = `<div class="fw-h"><span class="fw-t">${title}</span><span class="spacer"></span><button data-fw="max" title="最大化／還原（或雙擊標題列）">⤢</button><button data-fw="x" title="關閉（Esc）">✕</button></div><div class="fw-b"></div>`;
    document.body.appendChild(el); front(el);
    el.addEventListener('mousedown', () => front(el));
    const hd = el.querySelector('.fw-h');
    hd.addEventListener('mousedown', (e) => {
      if (e.target.closest('button') || el.classList.contains('max')) return;
      e.preventDefault();
      const sx = e.clientX - el.offsetLeft, sy = e.clientY - el.offsetTop;
      const mv = (ev) => { el.style.left = `${Math.min(innerWidth - 80, Math.max(-el.offsetWidth + 120, ev.clientX - sx))}px`; el.style.top = `${Math.min(innerHeight - 40, Math.max(0, ev.clientY - sy))}px`; };
      const up = () => { document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); };
      document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up);
    });
    hd.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) el.classList.toggle('max'); });
    el.querySelector('[data-fw=max]').onclick = () => el.classList.toggle('max');
    el.querySelector('[data-fw=x]').onclick = () => closeWin(key);
    let raf = 0;
    const ro = new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => el.querySelectorAll('.js-plotly-plot').forEach((p) => Plotly.Plots.resize(p))); });
    ro.observe(el);
    el._ro = ro;
    WM.wins.set(key, el);
    build(el.querySelector('.fw-b'));
    return el;
  }
  function closeWin(key) {
    const el = WM.wins.get(key); if (!el) return;
    el._ro.disconnect();
    el.querySelectorAll('.js-plotly-plot').forEach((p) => Plotly.purge(p));
    el.remove(); WM.wins.delete(key);
  }
  function closeTopWin() {
    let top = null, tz = -1;
    for (const [k, el] of WM.wins) if (+el.style.zIndex > tz) { tz = +el.style.zIndex; top = k; }
    if (top) closeWin(top);
  }
  function closeAllWins() { [...WM.wins.keys()].forEach(closeWin); }

  function openCell(item, group, cip) {
    if (!S.res) return;
    const cell = S.res.cells[item]?.[group]?.[cip]; if (!cell) return;
    const fs = allFindings().filter((x) => x.cell.item.name === item && x.cell.group === group);
    const rad = cell.item.kind === 'inline' && hasRadial(item);
    const at = S.res.groups.length > 1 ? ` @ ${esc(group)}` : '';
    openWin(`cell|${item}|${group}`, `${esc(short(item))}${at} ${S.cfg.cips.map((p) => { const x = S.res.cells[item][group][p]; return `<span class="pill ${x.level}">${S.cfg.cips.length > 1 ? `${esc(p)} ` : ''}${x.level === 'na' ? esc(x.reason) : esc(shiftTxt(x))}</span>`; }).join(' ')}${isLog(item) ? ' <span class="muted small">log 軸</span>' : ''}`, (b) => {
      const draw = () => {
        b.querySelectorAll('.js-plotly-plot').forEach((p) => Plotly.purge(p));
        b.innerHTML = `<div class="tw-ctrl">${trendXCtrl()}</div>
        <div class="fw-plots" style="grid-template-columns:${rad ? '1.5fr 1fr' : '1fr'}"><div class="fp"></div>${rad ? '<div class="fp"></div>' : ''}</div>
        <details class="fw-info"><summary>統計值${fs.length ? '與診斷' : ''}</summary>${statTable(item, group)}${fs.map(findingCard).join('')}</details>`;
        bindTrendX(b, () => { draw(); showTab(current); });
        const ps = b.querySelectorAll('.fp');
        plotInto(ps[0], fluid(trendFig(item, group, 400, { big: true })));
        if (rad) plotInto(ps[1], fluid(radialFig(item, group, 400)));
      };
      draw();
    });
  }
  function openCorrWin(y, x, group) {
    const at = S.res.groups.length > 1 && group !== '全部' ? ` @ ${esc(group)}` : '';
    openWin(`corr|${y}|${x}|${group}`, `${esc(short(y))} vs ${esc(short(x))}${at}`, (b) => {
      b.innerHTML = '<div class="fw-plots"><div class="fp"></div></div>';
      plotInto(b.querySelector('.fp'), fluid(corrFig(y, x, group, 420)));
    });
  }
  // ================================================================ check window (v2.8): one window for every suggested check
  // correlation (X／Y selectable) + resonance trend (both items as z-scores vs BSL over time) + "import data" when the partner column is missing
  function numericCols() { return S.ds.columns.filter((c) => c.type === 'number').map((c) => c.name); }
  /** best X column for a check sentence: keyword → category + layer; falls back to any column whose name shares the layer token */
  function guessX(f, text) {
    const it = f.cell.item, L = RU.layer(it.name), t = String(text || '');
    const dirS = Math.sign(f.cell.dir ?? f.cell.k) || 1;
    const strong = [...(f.rel || []), ...(f.xrel || [])].filter((r) => RU.relOf(r, dirS) === 'strong').sort((a, b) => Math.abs(b.k) - Math.abs(a.k))[0];
    if (!t) return strong?.item.name || (f.rel || [])[0]?.item.name || '';
    const m0 = t.match(/^(?:同層|鄰層|WAT)\s+(.+)$/); if (m0) { const hit = [...(f.rel || []), ...(f.xrel || [])].find((r) => short(r.item.name) === m0[1]); if (hit) return hit.item.name; }
    if (/^同組 yield／bin$/.test(t)) { const y = S.res.items.find((x) => x.kind === 'yield'); if (y) return y.name; }
    const wantThk = /THK|厚度|depth|dishing|erosion|topography/i.test(t), wantVia = /via/i.test(t), wantCd = /\bCD\b|線寬|space|ADI|AEI|trench/i.test(t);
    const lay = (t.match(/\b((?:TM|TV|M|V)\d+)\b/i) || [])[1]?.toUpperCase() || L;
    const inl = S.res.items.filter((x) => x.kind === 'inline' && x.name !== it.name);
    const pick = (fn) => inl.find((x) => RU.layer(x.name) === lay && fn(x)) || null;
    const c = wantThk ? pick((x) => x.cat === 'thk' || x.cat === 'topo') : wantVia ? pick((x) => x.cat === 'vcd') : wantCd ? pick((x) => x.cat === 'cd' || x.cat === 'vcd') : null;
    if (c) return c.name;
    if (/WAT|Rs|Rc|LK|SPA|VBD/i.test(t) && it.kind !== 'wat') { const w = (f.rel || []).find((q) => q.item?.kind === 'wat')?.item || S.res.items.find((x) => x.kind === 'wat' && RU.layer(x.name) === lay); if (w) return w.name; }
    if (/yield|bin|良率/i.test(t)) { const y = S.res.items.find((x) => x.kind === 'yield'); if (y) return y.name; }
    return '';
  }
  function zSeries(rows, name, bmean, bsd) { return rows.map((q) => { const v = num(q[name]); return v == null || !(bsd > 0) ? null : (v - bmean) / bsd; }); }
  function openCheckWin(f, opts = {}) {
    const c0 = f.cell, g = c0.group, cip = c0.cip, yName = c0.item.name, text = opts.text || '';
    const key = `chk|${yName}|${g}|${cip}|${text || opts.x || ''}`;
    const st = { y: yName, x: opts.x || guessX(f, text), group: g, conds: new Set([S.cfg.baseline, ...S.cfg.cips]) };
    const at = S.res.groups.length > 1 && g !== '全部' ? ` @ ${esc(g)}` : '';
    const reopen = { item: yName, group: g, cip, opts };
    openWin(key, `檢查：${esc(text || `${short(yName)} 的相關`)}${at}`, (b) => {
      const draw = () => {
        b.querySelectorAll('.js-plotly-plot').forEach((p) => Plotly.purge(p));
        const cols = numericCols(), opt = (cur) => `<option value="">（選擇欄位）</option>` + cols.map((n) => `<option value="${esc(n)}" ${n === cur ? 'selected' : ''}>${esc(short(n))}</option>`).join('');
        const rowsG = st.group === '全部' ? S.ds.rows : S.res.byG.get(st.group) || [];
        const rows = rowsG.filter((q) => st.conds.has(S.res.cOf(q)));
        const hasX = st.x && cols.includes(st.x);
        const allC = (S.vis ? S.vis.order : [S.cfg.baseline, ...S.cfg.cips]).slice();
        // verdict
        let v = '', vk = '';
        if (!hasX) { v = `資料中沒有對應「${esc(text || '此檢查')}」的欄位。從右邊選一個欄位，或用「＋ 匯入資料補進」把 inline／機台／yield 檔以 wafer id 合併進來。`; vk = 'need'; }
        else {
          const cf = corrFig(st.y, st.x, st.group, 420, false, { conds: [...st.conds] }), all = cf.stats.find((q) => q.cond === '全部'), inC = cf.stats.find((q) => q.cond === cip);
          const r = all?.r, ar = r == null ? null : Math.abs(r);
          const rel = [...(f.rel || []), ...(f.xrel || [])].find((q) => q.item.name === st.x);
          const expS = rel && rel.sign ? Math.sign(f.cell.dir ?? f.cell.k) * rawSign(st.y, rel.sign) : 0;
          const dirTxt = expS && r != null ? (Math.sign(r) === expS ? '，方向與物理預期一致' : '，方向與物理預期相反') : '';
          const cx = st.group !== '全部' ? S.res.cells[st.x]?.[st.group]?.[cip] : null;
          v = `${short(st.x)}${cx ? ` ${shiftTxt(cx)}` : ''}　${RU.fmtR(r)}（N ${cf.n}）${inC && inC.r != null ? `，CIP 內 ${RU.fmtR(inC.r)}` : ''} → ${ar == null ? '樣本不足' : ar >= 0.5 ? '<b>有關聯</b>' : ar >= 0.3 ? '<b>弱關聯</b>' : '<b>關聯性不大</b>，這個 item 無法解釋偏移'}${dirTxt}`;
          vk = ar == null ? '' : ar >= 0.5 ? 'hit' : ar >= 0.3 ? 'warn' : '';
          b._cf = cf;
        }
        b.innerHTML = `<div class="tw-ctrl"><span class="lab">Y</span><select data-ck="y">${opt(st.y)}</select><span class="lab">X</span><select data-ck="x">${opt(st.x)}</select>
            ${S.res.groups.length > 1 ? `<span class="lab">${esc(S.cfg.groupCol || '分組')}</span><select data-ck="g"><option value="全部" ${st.group === '全部' ? 'selected' : ''}>全部</option>${S.res.groups.filter((x) => x !== '全部').map((x) => `<option value="${esc(x)}" ${x === st.group ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>` : ''}
            <span class="lab">條件</span><span class="chips">${allC.map((cd) => `<span class="chip ${st.conds.has(cd) ? 'on' : ''}" data-cond="${esc(cd)}"><i class="dot" style="background:${condColor(cd)}"></i>${esc(cd)}</span>`).join('')}</span>
            <span class="spacer"></span><button class="btn sm" data-ck="imp" title="以 wafer id 自動合併；長表會先轉寬表">＋ 匯入資料補進</button></div>
          <div class="tw-v ${vk}">${v}</div>
          <div class="ck-plots"><div><div class="ft">相關</div><div class="plot" id="ckCorr"></div></div>
          <div><div class="ft">兩個 item 的 trend</div><div class="tw-ctrl ck-x">${trendXCtrl()}</div><div class="plot" id="ckTrend"></div></div></div>`;
        b.querySelector('[data-ck=y]').onchange = (e) => { st.y = e.target.value; draw(); };
        b.querySelector('[data-ck=x]').onchange = (e) => { st.x = e.target.value; draw(); };
        const gs = b.querySelector('[data-ck=g]'); if (gs) gs.onchange = (e) => { st.group = e.target.value; draw(); };
        b.querySelectorAll('[data-cond]').forEach((x) => (x.onclick = () => { const cd = x.dataset.cond; if (st.conds.has(cd)) { if (st.conds.size > 1) st.conds.delete(cd); } else st.conds.add(cd); draw(); }));
        bindTrendX(b, draw);
        b.querySelector('[data-ck=imp]').onclick = () => { S.reopenCheck = reopen; $('file2').click(); };
        if (!hasX) { b.querySelector('#ckCorr').innerHTML = '<div class="muted small" style="padding:30px;text-align:center">選擇 X 欄位後顯示散佈圖</div>'; b.querySelector('#ckTrend').innerHTML = ''; return; }
        { const cf = fluid(b._cf); cf.layout.legend = { orientation: 'h', x: 0, y: 1.08, font: { size: 10.5 } }; Plotly.newPlot(b.querySelector('#ckCorr'), cf.data, cf.layout, { ...CFG, displayModeBar: false }).then(bindHi); }
        // v3.5 paired trend: two stacked panels (Y item above, X item below) sharing the wafer axis, raw values, points by condition + rolling mean per item
        const c = S.cfg;
        const ord = orderRows(rows.filter((q) => num(q[st.y]) != null && num(q[st.x]) != null)), tx = trendX(ord);
        const xs = tx.xs;
        const w = Math.max(7, Math.round(ord.length / 25)), roll = (a) => a.map((_, i) => { const seg = a.slice(Math.max(0, i - w + 1), i + 1).filter((x) => x != null); return seg.length ? seg.reduce((p, q) => p + q, 0) / seg.length : null; });
        const cipIdx = ord.map((q, i) => (S.res.cOf(q) === cip ? i : -1)).filter((i) => i >= 0);
        const tr = [];
        const panel = (name, ax) => {
          const vals = ord.map((q) => (isLog(name) ? Math.log10(num(q[name])) : num(q[name])));
          for (const cd of allC) {
            if (!st.conds.has(cd)) continue;
            const idx = ord.map((q, i) => (S.res.cOf(q) === cd ? i : -1)).filter((i) => i >= 0); if (!idx.length) continue;
            tr.push(tag({ type: 'scatter', mode: 'markers', name: `${cd === c.baseline ? 'BSL ' : ''}${cd}`, legendgroup: cd, showlegend: ax === 'y', x: idx.map((i) => xs[i]), y: idx.map((i) => ord[i][name]), text: idx.map((i) => ord[i][c.waferCol]),
              marker: { color: condColor(cd), size: cd === c.baseline ? 4 : 6, opacity: cd === c.baseline ? 0.6 : 0.85 }, yaxis: ax, hovertemplate: `%{text}<br>%{y}<extra>${esc(cd)}</extra>` }, cd, 'pts'));
          }
          const rm = roll(vals).map((v) => (v == null ? null : isLog(name) ? 10 ** v : v));
          tr.push({ type: 'scatter', mode: 'lines', name: `${short(name)} 移動平均`, legendgroup: 'roll', showlegend: ax === 'y', x: xs, y: rm, yaxis: ax, line: { color: '#1F3B63', width: 2.2 }, hoverinfo: 'skip' });
        };
        panel(st.y, 'y'); panel(st.x, 'y2');
        const L = baseLayout(420);
        L.xaxis.title = { text: tx.title, font: { size: 10.5, color: '#667085' } }; L.xaxis.type = tx.type; L.xaxis.zeroline = false; L.margin = { l: 56, r: 8, t: 10, b: 40 };
        L.yaxis = { ...L.yaxis, domain: [0.56, 1], title: axTitle(st.y, isLog(st.y) ? '，log' : ''), type: isLog(st.y) ? 'log' : 'linear' };
        L.yaxis2 = { ...baseLayout(0).yaxis, domain: [0, 0.44], title: axTitle(st.x, isLog(st.x) ? '，log' : ''), type: isLog(st.x) ? 'log' : 'linear', anchor: 'x' };
        L.legend = { orientation: 'h', x: 0, y: 1.08, font: { size: 10.5 } };
        L.shapes = [];
        if (cipIdx.length && (cipIdx[cipIdx.length - 1] - cipIdx[0]) < 0.7 * ord.length) L.shapes.push({ type: 'rect', xref: 'x', yref: 'paper', x0: xs[cipIdx[0]], x1: xs[cipIdx[cipIdx.length - 1]], y0: 0, y1: 1, fillcolor: condColor(cip), opacity: 0.08, line: { width: 0 }, layer: 'below' });
        delete L.height; L.autosize = true;
        Plotly.newPlot(b.querySelector('#ckTrend'), orderTraces(tr), L, { ...CFG, displayModeBar: false }).then(bindHi);
      };
      draw();
    }, { wide: true });
  }
  function statTable(item, group) {
    const cs = S.res.cells[item][group], first = Object.values(cs)[0], it = itemOf(item);
    const fold = it.metric === 'fold', rate = it.metric === 'rate', inl = it.kind === 'inline';
    const hd = `<th>Series</th><th>N</th><th>Mean</th><th>σ</th>${fold ? '<th>Median</th>' : ''}${rate ? '<th>異常率</th>' : ''}${inl && S.res.hasWiw ? '<th>片內 σ</th>' : ''}<th>${fold ? '倍數' : rate ? '異常率差' : 'K-shift'}</th>${inl ? '<th>W2W σ 倍數</th>' : ''}`;
    return `<table class="tstat"><tr>${hd}</tr>
      <tr><td><i class="dot" style="background:${condColor(S.cfg.baseline)}"></i>BSL ${esc(S.cfg.baseline)}</td><td>${first.bn}</td><td>${f4(first.bmean)}</td><td>${f4(first.bsd)}</td>${fold ? `<td>${f4(first.bmedian)}</td>` : ''}${rate ? `<td>${pct(first.rateB)}</td>` : ''}${inl && S.res.hasWiw ? `<td>${f4(first.wiwB)}</td>` : ''}<td>—</td>${inl ? '<td>—</td>' : ''}</tr>
      ${S.cfg.cips.map((p) => { const x = cs[p]; return `<tr><td><i class="dot" style="background:${cipColor(p)}"></i>${esc(p)}</td><td>${x.n}</td><td>${f4(x.mean)}</td><td>${f4(x.sd)}</td>${fold ? `<td>${f4(x.median)}</td>` : ''}${rate ? `<td>${pct(x.rateC)}</td>` : ''}${inl && S.res.hasWiw ? `<td>${f4(x.wiwC)}${x.wiwRatio != null ? ` <span class="pill ${x.wiwLevel}">×${x.wiwRatio.toFixed(1)}</span>` : ''}</td>` : ''}<td><span class="pill ${x.level}">${esc(shiftTxt(x))}</span></td>${inl ? `<td>${x.sdRatio != null ? `<span class="pill ${x.sdLevel}">×${x.sdRatio.toFixed(1)}</span>` : '—'}</td>` : ''}</tr>`; }).join('')}</table>`;
  }

  // ================================================================ trend matrix
  let io = null;
  const cellWorst = (x0, mode) => S.cfg.cips.reduce((a, p) => E.worse(a, E.worse(x0[p].level, mode === 'inline' ? x0[p].varLevel || 'na' : 'na')), 'na');
  const itemWorst = (it, mode) => S.res.groups.reduce((a, g) => E.worse(a, cellWorst(S.res.cells[it.name][g], mode)), 'na');
  function renderTrend() {
    S.dirty.trend = false; resetPlotQ();
    const r = S.res, c = S.cfg, el = $('trend'), mode = S.mode;
    el.querySelectorAll('.js-plotly-plot').forEach((p) => Plotly.purge(p));
    const mine = sortLayer(r.items.filter((i) => i.kind === mode));
    const abn = mine.filter((it) => isAbnL(itemWorst(it, mode)));
    const lf = (a) => (S.rowf.layers.length ? a.filter((it) => S.rowf.layers.includes(lkey(it.name))) : a);
    const list = lf(S.trend.mode === 'abn' ? abn : S.trend.mode === 'all' ? mine : r.items);
    const chips = [['abn', `異常與觀察（${abn.length}）`], ['all', `全部 ${MOD[mode]}（${mine.length}）`]];
    if (r.items.length > mine.length) chips.push(['inl', `全部 item（${r.items.length}）`]);
    const G = r.groups, layers = layersOf(mode);
    const cols = S.trend.cols || App.store.get('rpt-trend-cols', 3);
    const plotH = G.length > 1 ? 165 : { 2: 190, 3: 165, 4: 150, 5: 140 }[cols] || 165;
    el.innerHTML = `<div class="ctrl">
        <span>顯示</span><span class="chips">${chips.map(([k, l]) => `<span class="chip ${S.trend.mode === k ? 'on' : ''}" data-mode="${k}">${l}</span>`).join('')}</span>
        ${layers.length > 1 ? `<span>層別</span><span class="chips">${layers.map((L) => `<span class="chip ${S.rowf.layers.includes(L) ? 'on' : ''}" data-rlayer="${esc(L)}">${esc(L)}</span>`).join('')}</span>` : ''}
        ${trendXCtrl()}
        ${S.siteLevel ? `<span>粒度</span>${grainSeg()}` : ''}
      </div>
      ${G.length === 1 ? `<span>欄數</span><span class="chips">${[2, 3, 4, 5].map((n) => `<span class="chip ${cols === n ? 'on' : ''}" data-cols="${n}">${n}</span>`).join('')}</span>` : ''}
      ${list.length ? (G.length === 1
        // v3.12 single group → gallery: N items per row (default 3), each cell carries its own item header; fewer scrolls, points still legible
        ? `<div class="tmx gal c${cols}" style="grid-template-columns:repeat(${cols}, minmax(0, 1fr))">${list.map((it) => { const g = G[0], x0 = r.cells[it.name][g];
            return `<div class="mc ${cellWorst(x0, it.kind)}" data-item="${esc(it.name)}" data-group="${esc(g)}" data-cip="${esc(c.cips[0])}" title="點擊放大"><div class="mh"><b class="nm">${esc(short(it.name))}</b><span class="un">${esc(unit(it.name))}${it.metric === 'fold' ? '・log' : ''}</span>${c.cips.map((p) => `<span class="pill ${x0[p].level}">${c.cips.length > 1 ? `${esc(p)} ` : ''}${esc(shiftTxt(x0[p]))}</span>`).join('')}</div><div class="plot"></div></div>`; }).join('')}</div>`
        : `<div class="tmx" style="grid-template-columns:150px repeat(${G.length}, minmax(${G.length > 4 ? 200 : 240}px, 1fr))">
        <div class="th corner">${esc(c.groupCol ? `${c.groupCol} →` : '')}</div>${G.map((g) => `<div class="th">${esc(c.groupCol ? g : `${c.cips.join('、')} vs ${c.baseline}`)}</div>`).join('')}
        ${list.map((it) => `<div class="rh ${itemWorst(it, mode)}"><b>${esc(short(it.name))}</b><span>${esc(unit(it.name))}</span><span>${esc(RU.byId(it.cat).label.split('（')[0])}${it.metric === 'fold' ? '・log 軸' : it.metric === 'rate' ? `・固定值 ${f4(it.target)}` : ''}</span></div>` +
          G.map((g) => {
            const x0 = r.cells[it.name][g];
            return `<div class="mc ${cellWorst(x0, it.kind)}" data-item="${esc(it.name)}" data-group="${esc(g)}" data-cip="${esc(c.cips[0])}" title="點擊放大"><div class="mh">${c.cips.map((p) => `<span class="pill ${x0[p].level}">${c.cips.length > 1 ? `${esc(p)} ` : ''}${esc(shiftTxt(x0[p]))}</span>${it.kind === 'inline' && isAbnL(x0[p].varLevel) ? `<span class="pill ${x0[p].varLevel}">σ ×${Math.max(x0[p].sdRatio || 0, x0[p].wiwRatio || 0).toFixed(1)}</span>` : ''}`).join('')}</div><div class="plot"></div></div>`;
          }).join('')).join('')}</div>`) : `<div class="empty">目前沒有黃燈或橘燈的 ${MOD[mode]} item。切換到「全部 ${MOD[mode]}」可以看全部 trend。</div>`}`;
    el.querySelectorAll('[data-mode]').forEach((x) => (x.onclick = () => { S.trend.mode = x.dataset.mode; renderTrend(); }));
    el.querySelectorAll('[data-cols]').forEach((x) => (x.onclick = () => { S.trend.cols = +x.dataset.cols; App.store.set('rpt-trend-cols', S.trend.cols); renderTrend(); }));
    bindTrendX(el, renderTrend);
    el.querySelectorAll('[data-rlayer]').forEach((b) => (b.onclick = () => { const L = b.dataset.rlayer; S.rowf.layers = S.rowf.layers.includes(L) ? S.rowf.layers.filter((x) => x !== L) : [...S.rowf.layers, L]; S.dirty.report = true; renderTrend(); }));
    if (io) io.disconnect();
    io = new IntersectionObserver((ents) => ents.forEach((en) => {
      if (!en.isIntersecting) return;
      const cell = en.target; io.unobserve(cell);
      queuePlot(cell.querySelector('.plot'), () => trendFig(cell.dataset.item, cell.dataset.group, plotH, { mini: true, dense: G.length === 1 && cols >= 4 }));
    }), { rootMargin: '300px' });
    el.querySelectorAll('.mc').forEach((x) => io.observe(x));
  }

  // ================================================================ correlation tab
  function autoPairs() {
    const r = S.res, items = r.items, out = [];
    const worst = new Map();
    [...r.findings[S.mode], ...E.KINDS.filter((k) => k !== S.mode).flatMap((k) => r.findings[k])].forEach((f) => { if (!worst.has(f.cell.item.name)) worst.set(f.cell.item.name, f); });
    const abn = new Set(worst.keys());
    const grp = (a, b) => (worst.get(a) || worst.get(b))?.cell.group || '全部';
    const sev = (a, b) => Math.max(worst.get(a)?.score || 0, worst.get(b)?.score || 0);
    for (const it of items.filter((i) => i.kind === 'wat')) {
      for (const rel of RU.relatedInline(it.name, it.cat, items)) {
        const sg = rawSign(it.name, rel.sign);
        out.push({ y: it.name, x: rel.item.name, why: `${RU.byId(it.cat).label.split('（')[0]} ↔ ${RU.byId(rel.item.cat).label.replace('（inline）', '')}，預期${sg < 0 ? '負' : '正'}相關${it.metric === 'rate' ? '（讀值越低越異常）' : ''}`, sign: sg, abn: abn.has(it.name) || abn.has(rel.item.name), inl: 1, group: grp(it.name, rel.item.name), sev: sev(it.name, rel.item.name) });
      }
    }
    // yield ↔ WAT: expected sign from the WAT category's "bad" direction (WAT worse → yield lower)
    for (const y of items.filter((i) => i.kind === 'yield')) for (const w of items.filter((i) => i.kind === 'wat')) {
      const bad = RU.byId(w.cat).bad; if (!bad) continue;
      const sg = (RU.byId(y.cat).bad === 'down' ? 1 : -1) * (bad === 'up' ? -1 : 1);
      out.push({ y: y.name, x: w.name, why: `${RU.byId(y.cat).label.split('（')[0]} ↔ ${RU.byId(w.cat).label.split('（')[0]}，預期${sg < 0 ? '負' : '正'}相關`, sign: sg, abn: abn.has(y.name) || abn.has(w.name), inl: S.mode === 'yield' ? 1 : 0, group: grp(y.name, w.name), sev: sev(y.name, w.name) });
    }
    const seen = new Set();
    const wat = items.filter((i) => i.kind === 'wat');
    const XP = { 'lk|vbd': -1, 'rs|lk': -1, 'rs|vbd': +1, 'lk|spa': -1, 'rs|spa': +1 };
    for (let i = 0; i < wat.length; i++) for (let j = 0; j < wat.length; j++) {
      const a = wat[i], b = wat[j];
      const s = XP[`${a.cat}|${b.cat}`];
      const key = [a.name, b.name].sort().join('|');
      if (s && !seen.has(key) && RU.layer(a.name) && RU.layer(a.name) === RU.layer(b.name)) {
        seen.add(key);
        out.push({ y: a.name, x: b.name, why: `同層 WAT 交叉檢查（線寬／間距的取捨），預期${s < 0 ? '負' : '正'}相關`, sign: s, abn: abn.has(a.name) || abn.has(b.name), inl: 0, group: grp(a.name, b.name), sev: sev(a.name, b.name) });
      }
    }
    out.sort((a, b) => (b.sev > 0) - (a.sev > 0) || b.inl - a.inl || b.sev - a.sev);
    return out;
  }
  function renderCorr() {
    S.dirty.corr = false;
    const r = S.res, c = S.cfg, el = $('corr');
    const pairs = autoPairs();
    if (!S.corr.y) { const p = pairs[0]; S.corr.y = p ? p.y : r.items[0]?.name; S.corr.x = p ? p.x : (r.items[1] || r.items[0])?.name; S.corr.group = p ? p.group : '全部'; }
    const opts = (cur) => r.items.map((i) => `<option value="${esc(i.name)}" ${i.name === cur ? 'selected' : ''}>${esc(short(i.name))}${i.kind === 'inline' ? '（inline）' : ''}</option>`).join('');
    el.innerHTML = `<div class="corr-wrap">
      <div class="pairs"><h4>建議配對</h4>
        ${pairs.map((p, i) => `<div class="pair ${p.y === S.corr.y && p.x === S.corr.x ? 'on' : ''}" data-p="${i}">${p.abn ? '<span class="pill orange" style="font-size:10.5px">異常</span> ' : ''}<b>${esc(short(p.y))}</b> vs ${esc(short(p.x))}${p.group !== '全部' && r.groups.length > 1 ? ` <span class="muted small">@ ${esc(p.group)}</span>` : ''}<div class="why">${esc(p.why)}</div></div>`).join('') ||
          '<div class="muted small" style="padding:6px">沒有可自動配對的 WAT／inline 組合；也可以在右側自己選 X／Y。</div>'}
      </div>
      <div>
        <div class="ctrl"><span>Y</span><select id="cY">${opts(S.corr.y)}</select><span>X</span><select id="cX">${opts(S.corr.x)}</select>
          ${r.groups.length > 1 ? `<span>${esc(c.groupCol)}</span><select id="cG"><option ${S.corr.group === '全部' ? 'selected' : ''}>全部</option>${r.groups.map((g) => `<option ${g === S.corr.group ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>` : ''}
          <button class="btn sm" id="cWin" title="開成浮動視窗，可同時比對多組">⤢ 開視窗</button>
</div>
        <div class="cplot" id="cPlot"></div><div id="cStat"></div>
      </div></div>`;
    const draw = () => {
      if (!S.corr.y || !S.corr.x) return;
      const fig = corrFig(S.corr.y, S.corr.x, S.corr.group, 520);
      plotInto($('cPlot'), fig);
      const pr = pairs.find((p) => p.y === S.corr.y && p.x === S.corr.x);
      const all = fig.stats.find((s) => s.cond === '全部');
      const check = pr && all.r != null ? (Math.sign(all.r) === pr.sign ? `✔ 實際 r = ${all.r.toFixed(2)}，方向符合物理預期` : `✖ 實際 r = ${all.r.toFixed(2)}，方向與預期相反，請確認資料`) : '';
      $('cStat').innerHTML = `<table class="cstat"><tr><th>Condition</th><th>N</th><th>斜率${fig.logNote ? '（log）' : ''}</th><th>截距</th><th>r</th><th>R²</th><th>p（斜率）</th></tr>
        ${fig.stats.map((s) => `<tr><td>${s.cond === '全部' ? '<b>全部</b>' : `<i class="dot" style="background:${condColor(s.cond)}"></i>${esc(s.cond)}`}</td><td>${s.n || 0}</td><td>${s.b != null ? f4(s.b) : '—'}</td><td>${s.a != null ? f4(s.a) : '—'}</td>
          <td>${s.r != null ? s.r.toFixed(3) : '—'}</td><td>${s.r2 != null ? s.r2.toFixed(3) : '—'}</td><td>${s.p != null ? App.statsLib.fmtP(s.p) : '—'}</td></tr>`).join('')}</table>
        <div class="small" style="margin-top:6px">${esc(check)}${all.r2 != null && all.r2 < 0.1 ? '　R² 很低：兩者幾乎沒有線性關係，偏移不太可能由這個項目解釋。' : ''}</div>`;
    };
    el.querySelectorAll('[data-p]').forEach((x) => (x.onclick = () => { const p = pairs[+x.dataset.p]; S.corr.y = p.y; S.corr.x = p.x; S.corr.group = p.group; renderCorr(); }));
    $('cY').onchange = (e) => { S.corr.y = e.target.value; renderCorr(); };
    $('cX').onchange = (e) => { S.corr.x = e.target.value; renderCorr(); };
    if ($('cG')) $('cG').onchange = (e) => { S.corr.group = e.target.value; renderCorr(); };
    $('cWin').onclick = () => openCorrWin(S.corr.y, S.corr.x, S.corr.group);
    requestAnimationFrame(draw);
  }

  // ================================================================ export helpers
  /** render a figure off-screen → PNG data URL */
  async function figPng(fig, w, h, scale = 2) {
    if (!fig) return null;
    const div = document.createElement('div');
    div.style.cssText = `position:fixed;left:-20000px;top:0;width:${w}px;height:${h}px`;
    document.body.appendChild(div);
    try {
      await Plotly.newPlot(div, fig.data, { ...fig.layout, width: w, height: h }, { staticPlot: true });
      return await Plotly.toImage(div, { format: 'png', width: w, height: h, scale });
    } finally { Plotly.purge(div); div.remove(); }
  }
  const modulesPresent = () => E.KINDS.filter((k) => S.res.items.some((i) => i.kind === k));
  const busy = (msg) => { const b = $('busy'); b.hidden = !msg; if (msg || !b.classList.contains('prog')) { b.classList.remove('prog'); b.textContent = msg || ''; } };

  /** static one-page HTML (current module): overview lights + every HL with trend & partner chart */
  async function buildHtml() {
    const r = S.res, c = S.cfg, mode = S.mode, fs = r.findings[mode], d = (x) => App.fmtDate(x).slice(0, 10);
    const keep = { rowf: S.rowf, collapsed: S.collapsed }; S.rowf = { abn: false, layers: [] }; S.collapsed = new Set();   // export always shows the full table
    const cards = [];
    for (let i = 0; i < fs.length; i++) {
      busy(`產生圖表 ${i + 1} / ${fs.length}…`);
      const f = fs[i], m1 = mainFig(f, 260), m2 = partnerFig(f, 260);
      const a = await figPng(m1.fig, 560, 260), b = m2 ? await figPng(m2.fig, 560, 260) : null;
      cards.push(`<div class="xcard">${findingCard(f)}${factorVerdict(f) ? `<div class="vd" style="margin:-4px 0 6px">${esc(factorVerdict(f))}</div>` : ''}<div class="xfigs"><figure><figcaption>${esc(m1.title)}</figcaption><img src="${a}"></figure>${b ? `<figure><figcaption>${esc(m2.title)}${m2.note ? `　${esc(m2.note)}` : ''}</figcaption><img src="${b}"></figure>` : ''}</div></div>`);
    }
    const css = document.querySelector('style').textContent, ncolX = r.groups.length * c.cips.length;
    S.rowf = keep.rowf; S.collapsed = keep.collapsed;
    const title = `BEOL ${MOD[mode]} 戰報：${c.cips.join('、')}（CIP） vs ${c.baseline}（BSL）`;
    return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>${css}
body{background:#f4f6f9}.report{background:#fff;border:1px solid #e3e7ee;border-radius:12px;padding:22px 26px;margin:20px auto;max-width:1180px}
.lc{cursor:default}.xov{display:flex;gap:16px;flex-wrap:wrap;align-items:flex-start}.xcard{margin-bottom:16px;break-inside:avoid}.xcard .find{margin-bottom:6px}
.xfigs{display:grid;grid-template-columns:1fr 1fr;gap:10px}.xfigs figure{margin:0;border:1px solid #e3e7ee;border-radius:8px;padding:4px}.xfigs img{width:100%}.xfigs figcaption{font-size:12px;font-weight:600;padding:2px 4px}
@media print{.report{border:0;margin:0;padding:0}}</style></head>
<body><div class="report">
<div class="r-head"><div><h1>${esc(title)}</h1><div class="kcs">${kpiChips(mode)}</div></div>
<div class="meta">資料：${esc(S.file)}<br>${r.dateRange ? `期間：${d(r.dateRange[0])} ～ ${d(r.dateRange[1])}<br>` : ''}${S.grain === 'site' && S.siteLevel ? '量測點數（by Site value）' : 'wafer 數'}：${Object.entries(r.nWafer).map(([k, v]) => `${esc(k)} ${v.toLocaleString()}`).join('、')}<br>產生：${App.fmtDate(new Date())}</div></div>
<div class="r-sec">總覽點燈表${c.groupCol ? `（依 ${esc(c.groupCol)} 分組）` : ''}</div>
<div class="xov">${lightTable(mode, 'mean', ncolX > 8 ? 'compact' : 'normal')}${mode === 'inline' ? lightTable('inline', 'var', ncolX > 8 ? 'compact' : 'normal') : ''}</div>
<div class="r-sec">異常 HL（${fs.length}）</div>${cards.join('') || '<div class="ok-box">✔ 全部在綠燈範圍內</div>'}


</div></body></html>`;
  }
  const stampName = (base, ext) => `${base}_${S.cfg.cips.join('_')}_vs_${S.cfg.baseline}_${new Date().toISOString().slice(0, 10)}.${ext}`.replace(/[\\/:*?"<>|\s]/g, '_');
  async function exportHtml() {
    try {
      busy('產生 HTML…');
      const html = await buildHtml();
      App.download(stampName(`BEOL_${MOD[S.mode]}_Report`, 'html'), html, 'text/html');
      App.toast('已匯出 One-page HTML（圖已嵌入，可直接寄送）', 'ok');
    } catch (e) { console.error(e); App.toast(`匯出失敗：${e.message}`, 'err'); } finally { busy(''); }
  }
  async function printReport() {
    const w = window.open('', '_blank');
    if (!w) { App.toast('瀏覽器擋了新視窗；請改用「匯出 HTML」後再列印', 'err'); return; }
    w.document.write('<p style="font-family:sans-serif;padding:20px">產生列印版面中…</p>');
    try { const html = await buildHtml(); w.document.open(); w.document.write(html); w.document.close(); setTimeout(() => w.print(), 600); }
    catch (e) { w.close(); App.toast(`列印失敗：${e.message}`, 'err'); } finally { busy(''); }
  }

  // ================================================================ PPT export (PptxGenJS, native editable tables + chart images)
  const PC = { green: ['E6F4F1', '0B6E5F'], yellow: ['FBF1D8', '8A5A00'], orange: ['FBE3DA', 'B2371B'], na: ['EEF0F3', '98A2B3'] };
  const NAVY = '142238', TEAL = '0E7C86', FONT = 'Microsoft JhengHei', TFONT = 'Georgia';
  async function exportPpt() {
    if (!window.PptxGenJS) { App.toast('PPT 程式庫沒有載入（lite 版需要能連到 cdn.jsdelivr.net）；請改用完整版 BEOL_Report.html', 'err'); return; }
    const t0 = performance.now();
    try {
      const pptx = await buildPpt();
      busy('寫出 PPT…');
      await pptx.writeFile({ fileName: stampName('BEOL_Report', 'pptx') });
      App.toast(`已匯出 PPT（${pptx.slides.length} 頁，${((performance.now() - t0) / 1000).toFixed(1)} s）`, 'ok');
    } catch (e) { console.error(e); App.toast(`PPT 匯出失敗：${e.message}`, 'err'); } finally { busy(''); }
  }
  /** PPT lights table(s) for a module: native editable tables; N moves into the header when uniform per column.
   *  v3.10 fit: PowerPoint never renders a row shorter than its text (lines × 1.2 × font + margins), so the planner tries font 11 → 10 → 9 → 8.5 pt and margin 4 → 2 pt
   *  with per-row heights (category rows 9 pt) until the whole table fits the page; only then does it paginate. Returns {tables, addLights, tableH, paginate, fit}. */
  function lightTables(m, K) {
    const { r, c, SW, SH, BLUE, LVC, GREY, LINE, FONT, pptx } = K, MUTED = '595959';
    const its = r.items.filter((i) => i.kind === m);
    const views = m === 'inline' ? [['mean', '點燈表（均值 K-shift）'], ['var', '變異比較（W2W／WIW σ 倍數）']] : [['mean', '點燈表']];
    // v3.18 item column as wide as the longest name needs (long names such as "IM_THK_CU @ 07820.050 TMCUCMP_5" used to wrap to two lines and push the table off the slide),
    // up to what the value columns can spare; CJK characters count double
    const nc = r.groups.length * c.cips.length;
    const nameW = Math.max(0, ...its.map((it) => [...short(it.name)].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0)));
    const colW0 = Math.max(2.1, Math.min(nameW * 0.092 + 0.3, 5.2, SW - 1.2 - nc * 0.95));
    const colW = Math.min(1.6, (SW - 1.2 - colW0) / Math.max(1, nc));
    const many = nc > 8;
    const colN = r.groups.flatMap((g) => c.cips.map((p) => { const ns = new Set(its.map((it) => r.cells[it.name][g][p]).filter((x) => x.level !== 'na').map((x) => x.n)); return ns.size === 1 ? [...ns][0] : null; }));
    const nInHead = colN.length > 0 && colN.every((n) => n != null);
    const hcell = (text, hfs, align = 'center') => ({ text, options: { bold: true, color: 'FFFFFF', fill: { color: BLUE }, align, fontSize: hfs } });
    const headRow = (hfs) => [hcell(`${MOD[m]} item${c.groupCol ? `\n${c.groupCol} →` : ''}`, hfs, 'left'),
      ...r.groups.flatMap((g) => c.cips.map((p) => hcell(c.groupCol ? (c.cips.length > 1 ? `${g}\n${p}` : g) : `${p}\nvs ${c.baseline}`, hfs))).map((h, i) => (nInHead ? { ...h, text: `${h.text}\n${colN[i]}${nUnit()}` } : h))];
    const headLines = 1 + (c.groupCol ? 1 : 1) + (nInHead ? 1 : 0);
    const lineH = (fs, lines, margin) => (lines * fs * 1.2 + 2 * margin) / 72 + 0.02;
    const buildRows = (view, fs) => {
      const rows = [];
      for (const { label: glabel, its: catIts } of rowGroups(its, view)) {   // same order as on screen (by category or by metal layer)
        rows.push([{ text: glabel, options: { colspan: nc + 1, fill: { color: 'F2F2F2' }, color: MUTED, bold: true, fontSize: Math.min(9, fs) } }]);
        for (const it of catIts) rows.push([{ text: short(it.name), options: { bold: true, align: 'left', fontSize: fs } }, ...r.groups.flatMap((g) => c.cips.map((p) => {
          const x = r.cells[it.name][g][p];
          const lvl = view === 'var' ? x.varLevel : x.level;
          const fill = { color: lvl === 'orange' ? 'FBE3DA' : lvl === 'yellow' ? 'FBF1D8' : 'FFFFFF' };
          if (view === 'var') { const t = [x.sdRatio != null ? `W2W ×${x.sdRatio.toFixed(1)}` : '', x.wiwRatio != null ? `WIW ×${x.wiwRatio.toFixed(1)}` : ''].filter(Boolean).join('\n') || '—'; return { text: t, options: { color: LVC[lvl] || GREY, bold: true, align: 'center', fontFace: 'Arial', fontSize: fs, fill } }; }
          const main = { text: shiftTxt(x), options: { color: x.level === 'na' ? GREY : LVC[lvl], bold: x.level !== 'na', fontSize: x.level === 'na' && x.metric === 'rate' && x.failC ? Math.max(7.5, fs - 2) : fs } };
          return { text: x.level === 'na' && !(x.metric === 'rate' && x.failC) ? [{ text: '—', options: { color: GREY, fontSize: fs } }] : nInHead ? [main] : [{ ...main, options: { ...main.options, breakLine: true } }, { text: `${x.n}${nUnit()}`, options: { color: '7F7F7F', fontSize: Math.max(7.5, fs - 2.5) } }], options: { align: 'center', fontFace: 'Arial', fill, valign: 'middle' } };
        }))]);
      }
      return rows;
    };
    const tables = views.map(([view, vt]) => ({ view, vt, twoLine: view === 'var' ? r.hasWiw : !nInHead, fs: many ? 9.5 : 11, margin: many ? 2 : 4, rows: null, rowH: null }));
    const isHead = (row) => !!(row[0].options && row[0].options.colspan);
    /** per-row heights for one font / margin setting (header row first) */
    const heights = (t, rows, fs, margin) => [lineH(Math.max(8, fs - 0.5), headLines, margin), ...rows.map((row) => (isHead(row) ? lineH(Math.min(9, fs), 1, margin) : lineH(fs, t.twoLine ? 2 : 1, margin)))];
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    /** choose the largest font whose full table fits `avail`; falls back to the smallest (caller paginates) */
    const fit = (t, avail) => {
      const steps = many ? [[9.5, 2], [9, 2], [8.5, 2]] : [[11, 4], [11, 2], [10, 2], [9, 2], [8.5, 2]];
      let pick = null;
      for (const [fs, margin] of steps) { const rows = buildRows(t.view, fs), hs = heights(t, rows, fs, margin); if (sum(hs) + 0.05 <= avail) { pick = { fs, margin, rows, hs }; break; } }
      if (!pick) { const [fs, margin] = steps[steps.length - 1]; const rows = buildRows(t.view, fs); pick = { fs, margin, rows, hs: heights(t, rows, fs, margin) }; }
      t.fs = pick.fs; t.margin = pick.margin; t.rows = pick.rows; t.rowH = pick.hs; t.fits = sum(pick.hs) + 0.05 <= avail;
      return t;
    };
    const tableH = (t, slice) => sum(t.rowH ? t.rowH.slice(0, (slice ? slice.length : t.rows.length) + 1) : []) + 0.05;
    const addLights = (s, t, y, rowsSlice) => {
      const idx = rowsSlice.map((row) => t.rows.indexOf(row));
      const rh = [t.rowH[0], ...idx.map((i) => t.rowH[i + 1])];
      s.addTable([headRow(Math.max(8, t.fs - 0.5)), ...rowsSlice], { x: Math.max(0.6, (SW - colW0 - colW * nc) / 2), y, w: colW0 + colW * nc, colW: [colW0, ...Array(nc).fill(colW)], fontFace: FONT, fontSize: t.fs, rowH: rh, valign: 'middle', margin: t.margin, border: { type: 'solid', pt: 0.5, color: LINE }, autoPage: false });
    };
    /** page slices that fit `avail`: fit() first (font / margin), then cut by real row heights, never leaving a category header at the bottom */
    const paginate = (t, avail) => {
      fit(t, avail);
      if (t.fits) return [t.rows];
      const chunks = []; let i = 0;
      while (i < t.rows.length) {
        let h = t.rowH[0] + 0.05, end = i;
        while (end < t.rows.length && h + t.rowH[end + 1] <= avail) { h += t.rowH[end + 1]; end++; }
        if (end === i) end = i + 1;
        if (end < t.rows.length && isHead(t.rows[end - 1])) end--;
        const sl = t.rows.slice(i, end);
        if (i > 0 && !isHead(sl[0])) { let j = i - 1; while (j > 0 && !isHead(t.rows[j])) j--; if (isHead(t.rows[j])) sl.unshift(t.rows[j]); }
        chunks.push(sl); i = end;
      }
      return chunks;
    };
    return { tables, addLights, tableH, paginate, fit };
  }
  /** v3.8 layer order for stacks: (Mx, Vx−1) belong to the same metal layer → M1, M2, V1, M3, V2 …; TM／TV after the Mx stack; items without a layer last; stable within a layer */
  const layerKey = (name) => { const m = (RU.layer(name) || '').match(/^(TM|TV|M|V)(\d+)$/i); if (!m) return 1e6; const pre = m[1].toUpperCase(), n = +m[2]; return (pre.startsWith('T') ? 1000 : 0) + (pre.endsWith('V') ? (n + 1) * 10 + 1 : n * 10); };
  const sortLayer = (items) => items.map((it, i) => ({ it, i, k: layerKey(it.name) })).sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.it);
  // ================================================================ v3.7 "Summary 排排站": one row per item — name cell | trend (means annotated) | K-shift; then the same stack for P-charts
  async function exportPptStack() {
    if (!window.PptxGenJS) { App.toast('PPT 程式庫沒有載入（lite 版需要能連到 cdn.jsdelivr.net）；請改用完整版 BEOL_Report.html', 'err'); return; }
    const t0 = performance.now();
    try {
      const pptx = await buildPptStack();
      busy('寫出 PPT…');
      await pptx.writeFile({ fileName: stampName('BEOL_Summary', 'pptx') });
      App.toast(`已匯出 Summary 排排站（${pptx.slides.length} 頁，${((performance.now() - t0) / 1000).toFixed(1)} s）`, 'ok');
    } catch (e) { console.error(e); App.toast(`PPT 匯出失敗：${e.message}`, 'err'); } finally { busy(''); }
  }
  /** adaptive stack layout: every group keeps its own column(s) — a group with ≤ maxRows items is one column, a longer one is split into
   *  ceil(n / maxRows) equal columns; two columns per page; row height follows the tallest column on the deck (capped 1.5 in) so pages match. */
  function stackLayout(groups, maxRows = 7) {
    const cols = [];
    for (const g of groups) { const n = g.items.length; if (!n) continue; const k = Math.ceil(n / maxRows), per = Math.ceil(n / k); for (let i = 0; i < k; i++) cols.push({ g: g.name, part: k > 1 ? `${i + 1}/${k}` : '', items: g.items.slice(i * per, (i + 1) * per) }); }
    const rows = Math.max(1, ...cols.map((c) => c.items.length));
    const pages = []; for (let i = 0; i < cols.length; i += 2) pages.push(cols.slice(i, i + 2));
    return { cols, rows, pages };
  }
  async function buildPptStack() {
    const r = S.res, c = S.cfg, mods = ['inline', 'wat', 'yield'].filter((m) => r.items.some((i) => i.kind === m));
    const pptx = new window.PptxGenJS();
    pptx.layout = 'LAYOUT_WIDE'; pptx.title = 'BEOL Summary 排排站';
    const SW = 13.33, SH = 7.5, RED = 'C00000', BLUE = '1F3FBF', INK = '000000', MUTED = '595959', LINE = 'BFBFBF', GREY = '808080';
    const LVC = { orange: 'C00000', yellow: 'B8860B', green: '2E7D32', na: '808080' };
    const cipHex = (p) => condColor(p).replace('#', '').toUpperCase();
    let page = 0, done = 0;
    const total = mods.reduce((a, m) => a + r.items.filter((i) => i.kind === m).length * r.groups.length * 2, 0);
    const tick = () => busy(`產生 Summary 圖表 ${++done} / ${total}…`);
    const strip = (u) => u.replace(/^data:/, '');
    const tb = (s, t, o) => s.addText(t, { fontFace: FONT, margin: 0, valign: 'top', ...o });
    /** condition legend (sample deck style): coloured square + "A廠 BSL" / "B廠 CIP", top right of every page */
    const legend = (s) => {
      const conds = [[c.baseline, 'BSL'], ...c.cips.map((p) => [p, 'CIP'])];
      conds.forEach(([p, role], i) => { const y = 0.18 + i * 0.26; s.addShape(pptx.ShapeType.rect, { x: SW - 2.45, y: y + 0.05, w: 0.16, h: 0.16, fill: { color: cipHex(p) }, line: { color: cipHex(p) } }); tb(s, `${p}  ${role}`, { x: SW - 2.22, y, w: 1.75, h: 0.26, fontSize: 11, bold: true, color: cipHex(p), valign: 'middle' }); });
    };
    const frame = (title, fo = {}) => {
      const s = pptx.addSlide(); page++; s.background = { color: 'FFFFFF' };
      tb(s, title, { x: fo.comment ? 0.6 : 2.5, y: 0.2, w: fo.comment ? SW - 1.2 : SW - 5.0, h: 0.55, fontSize: 24, bold: true, color: RED, align: 'center', fit: 'shrink' });
      s.addShape(pptx.ShapeType.rect, { x: 0, y: SH - 0.32, w: SW, h: 0.32, fill: { color: '262626' }, line: { color: '262626' } });
      tb(s, String(page), { x: 0, y: SH - 0.3, w: SW, h: 0.28, fontSize: 10, color: 'FFFFFF', align: 'center', valign: 'middle' });
      if (fo.comment) {   // v3.9: engineer's comment box under the title (stack pages); the condition legend moves down beside the group header
        s.addShape(pptx.ShapeType.rect, { x: 0.6, y: 0.82, w: SW - 1.2, h: 0.5, fill: { color: 'FFFFFF' }, line: { color: '000000', width: 1 } });
        s.addText([{ text: '● ', options: { color: RED, fontSize: 9, bold: true } }, { text: 'Wording', options: { color: INK, fontSize: 13 } }], { x: 0.72, y: 0.82, w: SW - 1.44, h: 0.5, fontFace: FONT, margin: 0, valign: 'middle' });
      } else legend(s);
      return s;
    };
    /** small inline legend: ■ A廠 BSL   ■ B廠 CIP (one line, 9pt) */
    const legendInline = (s, x, y, w) => {
      const conds = [[c.baseline, 'BSL'], ...c.cips.map((p) => [p, 'CIP'])];
      const runs = conds.flatMap(([p, role], i) => [{ text: '■ ', options: { color: cipHex(p), fontSize: 11, bold: true } }, { text: `${p}  ${role}${i < conds.length - 1 ? '      ' : ''}`, options: { color: cipHex(p), fontSize: 9, bold: true } }]);
      s.addText(runs, { x, y, w, h: 0.26, fontFace: FONT, margin: 0, valign: 'middle', fit: 'shrink' });
    };
    const section = (s, t, x, y, w) => { s.addShape(pptx.ShapeType.rect, { x, y: y + 0.07, w: 0.16, h: 0.16, fill: { color: 'FFFFFF' }, line: { color: BLUE, width: 1.5 } }); tb(s, t, { x: x + 0.26, y, w: w - 0.26, h: 0.3, fontSize: 14, bold: true, color: BLUE, underline: { style: 'sng' }, fit: 'shrink' }); };
    const bullets = (s, items, y, h) => s.addText(items.flatMap((runs, i) => [{ text: '● ', options: { color: RED, fontSize: 9, bold: true } }, ...runs.map((q) => ({ text: q.t, options: { color: q.c || INK, bold: true, fontSize: 13, breakLine: !!q.br } })), ...(i < items.length - 1 ? [{ text: '', options: { breakLine: true } }] : [])]),
      { x: 0.7, y, w: SW - 1.4, h: h || 0.32 * items.length + 0.1, fontFace: FONT, margin: 0, valign: 'top', paraSpaceAfter: 4, fit: 'shrink' });
    /** chart PNG for one stack row at the row's own aspect; tick fonts sized for the shrink; mean (bold) + pcs (small grey) annotated above the plot area */
    const rowPng = async (fig, w, h, annos, lastRow, opts = {}) => {
      const px = 150, pw = Math.round(w * px), ph = Math.round(h * px), fs = 17;
      const L = fig.layout; L.showlegend = false; L.font = { ...(L.font || {}), size: fs };
      for (const ax of ['xaxis', 'yaxis']) { L[ax] = L[ax] || {}; L[ax].tickfont = { ...(L[ax].tickfont || {}), size: fs }; L[ax].title = null; }
      const shortRow = h < 0.85;   // 6–7 rows per column: one annotation line (mean + pcs inline) and 3 y ticks so the plot area survives
      L.xaxis.showticklabels = opts.xAlways || !!lastRow;
      if (!opts.keepY) L.yaxis.nticks = h < 1.0 ? 3 : 4; else if (shortRow) { L.yaxis.tickvals = [-2.326, 0, 2.326]; L.yaxis.ticktext = ['0.01', '0.5', '0.99']; }
      L.plot_bgcolor = '#fafbfc';
      L.margin = { l: Math.round(fs * 3.4), r: 10, t: annos.length ? Math.round(fs * (shortRow ? 1.4 : 2.4)) : 8, b: lastRow || opts.xAlways ? Math.round(fs * 1.6) : 10 };
      L.annotations = annos.flatMap((a, i) => { const x = (i + 1) / (annos.length + 1); return shortRow ? [{ text: `<b>${a.t}</b>${a.n != null ? ` <span style="color:#8a94a6">(${a.n})</span>` : ''}`, x, y: 1, xref: 'paper', yref: 'paper', xanchor: 'center', yanchor: 'bottom', yshift: 2, showarrow: false, font: { size: fs + 1, color: a.c, family: 'Arial' } }] : [
        { text: `<b>${a.t}</b>`, x, y: 1, xref: 'paper', yref: 'paper', xanchor: 'center', yanchor: 'bottom', yshift: fs * 0.95, showarrow: false, font: { size: fs + 2, color: a.c, family: 'Arial' } },
        ...(a.n != null ? [{ text: `(${a.n})`, x, y: 1, xref: 'paper', yref: 'paper', xanchor: 'center', yanchor: 'bottom', yshift: 1, showarrow: false, font: { size: fs - 4, color: '#8a94a6', family: 'Arial' } }] : [])]; });
      const nPts = fig.data.reduce((a, t) => a + (t.mode && t.mode.includes('markers') && t.x ? t.x.length : 0), 0), msc = nPts > 1500 ? 1.25 : nPts > 600 ? 1.6 : 2.1;
      for (const t of fig.data) { if (t.marker && t.marker.size != null) t.marker.size = Array.isArray(t.marker.size) ? t.marker.size.map((v) => v * msc) : t.marker.size * msc; if (t.marker && t.marker.line && t.marker.line.width != null && !Array.isArray(t.marker.line.width)) t.marker.line.width *= 1.3; if (t.line && t.line.width) t.line.width *= 1.5; }
      const u = await figPng(fig, pw, ph); tick(); return strip(u);
    };
    /** one stacked page set: items in layer order, every group its own column(s); makeRow({it, g}) → {fig, annos, right:[{p,t,c}]} */
    const stack = async (its, title, makeRow, xTitle, opts = {}) => {
      const { rows, pages } = stackLayout(r.groups.map((g) => ({ name: g, items: its })), opts.maxRows || 7);
      if (!pages.length) return;
      // title 0.2–0.75 → comment box 0.82–1.32 → legend / group line 1.42–1.68 → rows
      const top = 1.42, bottom = SH - 0.45, gap = 0.3, nameW = 1.3, rightW = c.cips.length > 2 ? 1.15 : 0.9, pad = 0.06, head = 0.3;
      const rowH = Math.min(1.5, (bottom - top - head - 0.3) / rows);
      for (let pg = 0; pg < pages.length; pg++) {
        // a page with a single column (≤ 7 items, no groups) spans the full width → wide trend rows like the reference deck
        const nCol = pages[pg].length, colW = (SW - 1.2 - gap * (nCol - 1)) / nCol, chartW0 = colW - nameW - rightW - pad * 2;
        const chartW = opts.aspect ? Math.min(chartW0, (rowH - 0.06) * opts.aspect) : chartW0;   // quantile rows: narrower (≈ 2:1) so tails stand out
        const s = frame(`${title}${pages.length > 1 ? `（${pg + 1}/${pages.length}）` : ''}`, { comment: true });
        for (let ci = 0; ci < pages[pg].length; ci++) {
          const col = pages[pg][ci], x0 = 0.6 + ci * (colW + gap);
          tb(s, c.groupCol ? `${col.g}${col.part ? `（${col.part}）` : ''}` : '', { x: x0, y: top, w: nameW, h: head, fontSize: 12, bold: true, color: BLUE, align: 'left', valign: 'middle', fit: 'shrink' });
          if (ci === 0) legendInline(s, x0 + nameW + pad, top, chartW + rightW);
          // name column drawn as one contiguous table (sample deck look): shared borders, no gaps
          const n = col.items.length, yTop = top + head;
          s.addTable(col.items.map((it) => [{ text: [{ text: short(it.name), options: { bold: true, fontSize: rowH < 0.95 ? 10 : 11.5, color: INK, breakLine: !!unit(it.name) } }, ...(unit(it.name) ? [{ text: unit(it.name), options: { fontSize: 8.5, color: MUTED } }] : [])], options: { align: 'center', valign: 'middle', fill: { color: 'F2F2F2' } } }]),
            { x: x0, y: yTop, w: nameW, colW: [nameW], rowH, fontFace: FONT, border: { type: 'solid', pt: 0.75, color: '7F7F7F' }, margin: 2, autoPage: false });
          for (let k = 0; k < n; k++) {
            const it = col.items[k], g = col.g, last = k === n - 1, y0 = yTop + k * rowH, h = rowH - 0.06;
            const { fig, annos, right } = makeRow({ it, g });
            // narrow chart (quantile rows): the mean／P50 readouts move out of the chart into the right-hand text, one line per condition
            const narrow = chartW < 2.6, rw = narrow ? colW - nameW - chartW - pad * 2 : rightW;
            if (fig) { const png = await rowPng(fig, chartW, h, narrow ? [] : annos, last, opts); s.addImage({ data: png, x: x0 + nameW + pad, y: y0 + 0.03, w: chartW, h }); }
            else tb(s, '無資料', { x: x0 + nameW + pad, y: y0, w: chartW, h, fontSize: 10, color: MUTED, align: 'center', valign: 'middle' });
            const annoRuns = narrow ? annos.map((a) => ({ text: `${a.t}${a.n != null ? ` (${a.n})` : ''}`, options: { fontSize: 9, bold: true, color: a.c.replace('#', '').toUpperCase(), fontFace: 'Arial', breakLine: true } })) : [];
            s.addText([...annoRuns, ...right.flatMap((q, i) => [...(c.cips.length > 1 ? [{ text: `${q.p} `, options: { fontSize: 8.5, color: cipHex(q.p), bold: true } }] : []), { text: q.t, options: { fontSize: right.length > 2 ? 11 : 13, bold: true, color: q.c, fontFace: 'Arial', breakLine: i < right.length - 1 } }])],
              { x: x0 + nameW + pad * 2 + chartW, y: y0, w: rw, h: rowH, fontFace: FONT, margin: 0, align: 'left', valign: 'middle', fit: 'shrink' });
            if (last) tb(s, xTitle(it), { x: x0 + nameW + pad, y: y0 + rowH + 0.01, w: chartW, h: 0.2, fontSize: 8.5, color: MUTED, align: 'center' });
          }
        }
      }
    };
    const hlLines = (m) => { const by = new Map(); for (const f of r.findings[m]) { const k = `${r.groups.length > 1 ? f.cell.group + ' ' : ''}${f.cell.cip}`; if (!by.has(k)) by.set(k, []); by.get(k).push(`${short(f.cell.item.name)} ${shiftTxt(f.cell)}`); } return [...by].map(([k, a]) => ({ k, a })); };
    // ---- cover
    {
      const s = frame(`Summary 排排站：${c.cips.join('、')} vs ${c.baseline}`);
      const runs = [];
      for (const m of mods) { const its = sortLayer(r.items.filter((i) => i.kind === m)); runs.push([{ t: `${MOD[m]}　` }, { t: `${its.length} item × ${r.groups.length} 組`, c: BLUE }, { t: `　${its.map((i) => short(i.name)).slice(0, 12).join('、')}${its.length > 12 ? '…' : ''}` }]); }
      runs.push([{ t: '條件　' }, { t: `${c.baseline} BSL ${r.nWafer[c.baseline] || 0} ${nWord()}`, c: cipHex(c.baseline) }, ...c.cips.map((p) => ({ t: `　${p} ${r.nWafer[p] || 0} ${nWord()}`, c: cipHex(p) })), ...(nWord() === '點' ? [{ t: '　（by Site value：每個量測點一個值）' }] : [])]);
      if (c.groupCol) runs.push([{ t: `${c.groupCol}　` }, { t: r.groups.join('、'), c: BLUE }]);
      runs.push([{ t: '頁序　' }, { t: mods.map((m) => `${MOD[m]} 點燈表 → trend 排排站 → quantile 排排站`).join('；'), c: BLUE }]);
      runs.push([{ t: '每列　' }, { t: `項目｜trend：BSL mean、CIP mean（括號 = ${nWord()}數）｜K-shift（σ）`, c: BLUE }, { t: '；quantile：x = 量測值、y = 常態分位（機率），每條件一條線' }]);
      bullets(s, runs, 1.3, 4.5);
    }
    // ---- per module: lights table page(s) → trend stack → quantile stack
    const xT = () => { const by = orderBy(); return `wafer 順序（依 ${short(by)}）`; };
    for (const m of mods) {
      const its = sortLayer(r.items.filter((i) => i.kind === m));
      const { tables, addLights, tableH, paginate, fit } = lightTables(m, { r, c, SW, SH, BLUE, LVC, GREY, LINE, FONT, pptx });
      const Lhl = hlLines(m).slice(0, 4), sumY = 1.1 + 0.33 * Math.max(1, Lhl.length) + 0.2;
      const addSummary = (s) => bullets(s, Lhl.length ? Lhl.map((l) => [{ t: `${l.k}　` }, { t: l.a.join('、'), c: BLUE }]) : [[{ t: 'CIP 與 BSL match', c: BLUE }]], 1.0, 1.4);
      tables.forEach((t) => fit(t, SH - 0.5 - sumY - 0.1));
      const totalH = tables.reduce((a, t) => a + tableH(t) + 0.45, 0);
      if (sumY + totalH <= SH - 0.5) {
        const s = frame(`${MOD[m]} 點燈表`); addSummary(s); let y = sumY;
        tables.forEach((t, i) => { if (tables.length > 1) { section(s, t.vt, 0.6, y, 6); y += 0.4; } addLights(s, t, y, t.rows); y += tableH(t) + 0.25; });
      } else for (const t of tables) { const chunks = paginate(t, SH - 0.5 - sumY - 0.1); chunks.forEach((sl, pg) => { const s = frame(`${MOD[m]} ${t.vt}${chunks.length > 1 ? `（${pg + 1}/${chunks.length}）` : ''}`); addSummary(s); addLights(s, t, sumY, sl); }); }
      await stack(its, `${MOD[m]} Summary 排排站 ｜ ${c.cips.join('、')} vs ${c.baseline}`, ({ it, g }) => {
        const fig = trendFig(it.name, g, 300, { mini: true });
        const cells = r.cells[it.name][g], c0 = cells[c.cips[0]];
        const mv = (x, b) => (it.metric === 'fold' ? f4(b ? x.bmedian : x.median) : f4(b ? x.bmean : x.mean));   // fixed-value items: the mean, no %
        const annos = [{ t: c0 ? mv(c0, true) : '—', n: c0 ? c0.bn : null, c: condColor(c.baseline) }, ...c.cips.map((p) => ({ t: cells[p].level === 'na' ? '—' : mv(cells[p]), n: cells[p].level === 'na' ? null : cells[p].n, c: condColor(p) }))];
        const right = c.cips.map((p) => ({ p, t: it.metric === 'rate' ? '' : shiftTxt(cells[p]), c: LVC[cells[p].level] }));
        return { fig, annos, right };
      }, () => xT());
      await stack(its, `${MOD[m]} Quantile 排排站 ｜ Normal Quantile vs 量測值`, ({ it, g }) => {
        const Q = qStats(it.name, g), fig = qFig(it.name, g, 300, { mini: true, stats: Q });
        const cells = r.cells[it.name][g], sB = Q.series[c.baseline];
        const annos = [{ t: sB ? `P50 ${f4(sB.p50)}` : '—', n: sB ? sB.n : null, c: condColor(c.baseline) }, ...c.cips.map((p) => { const sq = Q.series[p]; return { t: sq ? `P50 ${f4(sq.p50)}` : '—', n: sq ? sq.n : null, c: condColor(p) }; })];
        const right = c.cips.map((p) => { const x = cells[p]; return { p, t: it.metric === 'rate' ? '' : shiftTxt(x), c: LVC[x.level] }; });
        return { fig, annos, right };
      }, (it) => `${short(it.name)}${unit(it.name) ? ` (${unit(it.name)})` : ''}${it.metric === 'fold' ? '，log' : ''}`, { xAlways: true, keepY: true, maxRows: 5, aspect: 2.0 });
    }
    return pptx;
  }
  async function buildPpt() {
    // v3.3 design language (docs/PPT_STYLE.md): white page, red centred title = item + shift, summary bullets with numbers in blue,
    // blue ☐ section headers, K mini-table beside every chart (the readout) — charts carry no legend; dark footer band with the page number only.
    const r = S.res, c = S.cfg, mods = modulesPresent(), d = (x) => App.fmtDate(x).slice(0, 10);
    const pptx = new window.PptxGenJS();
    pptx.layout = 'LAYOUT_WIDE';      // 13.33 × 7.5 in
    pptx.title = 'BEOL 分析戰報';
    const SW = 13.33, SH = 7.5;
    const RED = 'C00000', BLUE = '1F3FBF', INK = '000000', MUTED = '595959', LINE = 'BFBFBF', GREY = '808080';
    const LVC = { orange: 'C00000', yellow: 'B8860B', green: '2E7D32', na: '808080' };
    const CIPH = ['1F3FBF', 'E8590C', '0F9D8A', 'B5179E', '6741D9'];
    const cipHex = (p) => condColor(p).replace('#', '').toUpperCase();
    let page = 0, done = 0, total = 0;
    const strip = (u) => u.replace(/^data:/, '');
    const tick = () => busy(`產生 PPT 圖表 ${++done} / ${total}…`);
    for (const m of mods) total += Math.min(12, r.findings[m].length) * 2 + r.items.filter((i) => i.kind === m).length * r.groups.length;
    if (!S.pptDetail) S.pptDetail = 'auto';
    const pcs = (n) => `${n}${nUnit()}`;
    const tb = (s, t, o) => s.addText(t, { fontFace: FONT, margin: 0, valign: 'top', ...o });
    const frame = (title) => {
      const s = pptx.addSlide(); page++;
      s.background = { color: 'FFFFFF' };
      tb(s, title, { x: 0.6, y: 0.22, w: SW - 1.2, h: 0.6, fontSize: 26, bold: true, color: RED, align: 'center', fit: 'shrink' });
      s.addShape(pptx.ShapeType.rect, { x: 0, y: SH - 0.32, w: SW, h: 0.32, fill: { color: '262626' }, line: { color: '262626' } });
      tb(s, String(page), { x: 0, y: SH - 0.3, w: SW, h: 0.28, fontSize: 10, color: 'FFFFFF', align: 'center', valign: 'middle' });
      return s;
    };
    const section = (s, t, x, y, w) => { s.addShape(pptx.ShapeType.rect, { x, y: y + 0.07, w: 0.16, h: 0.16, fill: { color: 'FFFFFF' }, line: { color: BLUE, width: 1.5 } }); tb(s, t, { x: x + 0.26, y, w: w - 0.26, h: 0.3, fontSize: 14, bold: true, color: BLUE, underline: { style: 'sng' }, fit: 'shrink' }); };
    /** summary bullets: red dot, black bold, numbers / conclusions in blue. items = array of run arrays [{t, c}] */
    const bullets = (s, items, y, h) => s.addText(items.flatMap((runs, i) => [{ text: '● ', options: { color: RED, fontSize: 9, bold: true } }, ...runs.map((q) => ({ text: q.t, options: { color: q.c || INK, bold: true, fontSize: 13, breakLine: !!q.br } })), ...(i < items.length - 1 ? [{ text: '', options: { breakLine: true } }] : [])]),
      { x: 0.7, y, w: SW - 1.4, h: h || 0.32 * items.length + 0.1, fontFace: FONT, margin: 0, valign: 'top', paraSpaceAfter: 4, fit: 'shrink' });
    /** K mini-table: one row per condition, name in condition colour, value in light colour */
    /** rough text width in inches (Arial-ish): CJK 1.0 em, latin/digits 0.58 em */
    const tw = (t, fs) => [...String(t || '')].reduce((a, ch) => a + (/[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1 : 0.7), 0) * fs / 72;
    /** K table width that fits its longest name + value (never narrower than the requested width) */
    const kWidth = (rows, w, fs) => Math.max(w, 0.22 + Math.max(...rows.map((q) => tw(q.name, fs) + tw(q.val, fs) + 0.3)));
    const kTable = (s, x, y, rows, w = 1.6, fs = 10, rowH = 0.27, fixed = false) => {
      if (!fixed) w = kWidth(rows, w, fs);
      const nameW = Math.max(...rows.map((q) => tw(q.name, fs))) + 0.1, valW = w - nameW - 0.08;
      rows.forEach((q, i) => {
        s.addShape(pptx.ShapeType.rect, { x, y: y + i * rowH, w, h: rowH, fill: { color: 'FFFFFF' }, line: { color: LINE, width: 0.75 } });
        tb(s, q.name, { x: x + 0.04, y: y + i * rowH, w: nameW, h: rowH, fontSize: fs, bold: true, color: q.color, valign: 'middle', fontFace: 'Arial', fit: 'shrink' });
        tb(s, q.val, { x: x + 0.04 + nameW, y: y + i * rowH, w: valW, h: rowH, fontSize: fs, bold: true, color: q.vcolor || q.color, valign: 'middle', align: 'right', fontFace: 'Arial', fit: 'shrink' });
      });
      return rows.length * rowH;
    };
    const kRows = (item, g, withN = true) => [{ name: c.baseline, val: `BSL${withN ? ` (${r.cells[item][g][c.cips[0]].bn})` : ''}`, color: cipHex(c.baseline) },
      ...c.cips.map((p) => { const x = r.cells[item][g][p]; return { name: p, val: `${shiftTxt(x)}${withN && x.level !== 'na' ? ` (${x.n})` : ''}`, color: cipHex(p), vcolor: LVC[x.level] }; })];
    /** chart image for PPT: no legend, larger fonts, tight margins */
    /** fs = tick-label px at the PNG's own scale (figPng renders at scale 2); msc = marker-size multiplier so dots stay visible when the image is shrunk onto the slide */
    const pptFig = async (fig, w, h, fs = 20, msc = 2) => {
      if (!fig) return null;
      const L = fig.layout; L.showlegend = false; L.font = { ...(L.font || {}), size: fs };
      for (const ax of ['xaxis', 'yaxis']) { L[ax] = L[ax] || {}; L[ax].tickfont = { ...(L[ax].tickfont || {}), size: fs }; if (L[ax].title && typeof L[ax].title === 'object') L[ax].title.font = { ...(L[ax].title.font || {}), size: fs }; }
      L.margin = { l: Math.round(fs * 3.2), r: 12, t: 10, b: L.xaxis.title ? Math.round(fs * 2.6) : Math.round(fs * 1.6) };
      (L.annotations || []).forEach((a) => { if (a.font) a.font.size = Math.round(fs * 0.9); });
      for (const t of fig.data) { if (t.marker && t.marker.size != null) t.marker.size = Array.isArray(t.marker.size) ? t.marker.size.map((v) => v * msc) : t.marker.size * msc; if (t.marker && t.marker.line && t.marker.line.width != null && !Array.isArray(t.marker.line.width)) t.marker.line.width *= 1.3; if (t.line && t.line.width) t.line.width *= 1.5; }
      const u = await figPng(fig, w, h); tick(); return strip(u);
    };
    const okRows = (f) => checkRows(f).filter((q) => q.st === 'ok').map((q) => `${q.text}${q.note ? ` ${q.note}` : ''}`);
    const numLine = (f) => { const x = f.cell; return x.metric === 'rate' ? `固定值 ${f4(x.item.target)}：${x.failC ? `${x.failC} 片偏離` : '全部相符'}` : x.metric === 'fold' ? `median ${f4(x.median)} vs BSL ${f4(x.bmedian)}` : `mean ${f4(x.mean)} vs BSL ${f4(x.bmean)}`; };
    const hlTitle = (f) => `${short(f.cell.item.name)}${r.groups.length > 1 ? ` @ ${f.cell.group}` : ''}：${f.cell.cip} ${fTxt(f)}`;
    const cipN = (p) => r.nWafer[p] || 0;
    /** "P1 CIP1：Rs_M2 +1.7σ、Rc_V2 +2.6σ" — one line per group × CIP, abnormal items only, in HL order */
    const hlLines = (m) => { const by = new Map(); for (const f of r.findings[m]) { const k = `${r.groups.length > 1 ? f.cell.group + ' ' : ''}${f.cell.cip}`; if (!by.has(k)) by.set(k, []); by.get(k).push(`${short(f.cell.item.name)} ${fTxt(f)}`); } return [...by].map(([k, a]) => ({ k, a })); };
    // ================================================================ cover / summary: what shifted, per group × CIP; conditions + colours table carries the wafer counts
    {
      const s = frame(`BEOL 分析戰報：${c.cips.join('、')} vs ${c.baseline}`);
      const items = [];
      for (const m of mods) {
        const L = hlLines(m);
        if (!L.length) { items.push([{ t: `${MOD[m]}：` }, { t: 'CIP 與 BSL match', c: BLUE }]); continue; }
        const runs = [{ t: `${MOD[m]}　` }];
        L.slice(0, 6).forEach((l, i) => { runs.push({ t: `${i ? '　　　　' : ''}${l.k}　` }, { t: l.a.join('、'), c: BLUE, br: i < Math.min(L.length, 6) - 1 || L.length > 6 }); });
        if (L.length > 6) runs.push({ t: `　　　　…另 ${L.length - 6} 組，見 HL 總表`, c: MUTED });
        items.push(runs);
      }
      bullets(s, items, 1.1, 3.6);
      section(s, nWord() === '點' ? '條件與顏色（by Site value，括號為量測點數）' : '條件與顏色', 0.6, 5.0, 6);
      kTable(s, 0.6, 5.4, [{ name: c.baseline, val: `BSL (${cipN(c.baseline)})`, color: cipHex(c.baseline) }, ...c.cips.map((p) => ({ name: p, val: `CIP (${cipN(p)})`, color: cipHex(p) }))], 2.6, 11, Math.min(0.27, 1.6 / (c.cips.length + 1)));
    }
    for (const m of mods) {
      const its = r.items.filter((i) => i.kind === m);
      // ================================================================ light table(s): native, editable
      const { tables, addLights, tableH, paginate, fit } = lightTables(m, { r, c, SW, SH, BLUE, LVC, GREY, LINE, FONT, pptx });
      // ---- HL 總表 rows (built here so a short module can share the lights page)
      const fsAll = r.findings[m];
      const hc = (t) => ({ text: t, options: { bold: true, color: 'FFFFFF', fill: { color: BLUE }, align: 'left', fontSize: 10.5 } });
      const headH = [hc('燈'), hc(`${MOD[m]} item${r.groups.length > 1 ? ' @ 組' : ''}`), hc('偏移'), hc('對上什麼'), hc('先查')];
      const rowsS = fsAll.map((f) => {
        const lv = r.lvOf(f), oks = okRows(f), cr = checkRows(f), first = cr.find((q) => q.st === 'need' || q.st === 'weak') || cr.find((q) => q.st === 'ok' && q.tool) || cr.find((q) => q.st === 'ok');
        return [{ text: LVZH[lv], options: { color: LVC[lv], bold: true, align: 'center', fontSize: 11 } },
          { text: `${short(f.cell.item.name)}${r.groups.length > 1 ? ` @ ${f.cell.group}` : ''}`, options: { bold: true, fontSize: 10.5 } },
          { text: `${f.cell.cip} ${fTxt(f)}`, options: { fontFace: 'Arial', bold: true, color: LVC[lv], fontSize: 10.5 } },
          { text: oks.length ? oks.join('；') : '未對上 inline／機台／yield', options: { fontSize: 9.5, color: oks.length ? INK : MUTED } },
          { text: first ? `${CKI[first.st] || '·'} ${first.text}${first.st === 'ok' && first.note ? `　${first.note}` : ''}` : '—', options: { fontSize: 9.5 } }];
      });
      const Wc = [0.55, 2.3, 1.9, SW - 1.2 - 0.55 - 2.3 - 1.9 - 2.6, 2.6], hlRowH = 0.5;
      const addHL = (s, y, slice) => s.addTable([headH, ...slice], { x: 0.6, y, w: SW - 1.2, colW: Wc, fontFace: FONT, fontSize: 10, rowH: hlRowH, valign: 'middle', margin: 3, border: { type: 'solid', pt: 0.5, color: LINE }, autoPage: false });
      const Lhl = hlLines(m).slice(0, 4);
      const sumY = 1.1 + 0.33 * Math.max(1, Lhl.length) + 0.2;
      const addSummary = (s) => bullets(s, Lhl.length ? Lhl.map((l) => [{ t: `${l.k}　` }, { t: l.a.join('、'), c: BLUE }]) : [[{ t: 'CIP 與 BSL match', c: BLUE }]], 1.0, 1.4);
      tables.forEach((t) => fit(t, SH - 0.5 - sumY - 0.1));
      const totalLightH = tables.reduce((a, t) => a + tableH(t) + 0.45, 0), hlH = fsAll.length ? (fsAll.length + 1) * hlRowH + 0.5 : 0;
      if (sumY + totalLightH + hlH <= SH - 0.5) {
        // short module → one page: all light tables + HL table
        const s = frame(`${MOD[m]} 點燈表${fsAll.length ? '與 HL 總表' : ''}`); addSummary(s);
        let y = sumY;
        tables.forEach((t, i) => { if (i > 0 || tables.length > 1) { section(s, t.vt, 0.6, y, 6); y += 0.4; } addLights(s, t, y, t.rows); y += tableH(t) + 0.25; });
        if (fsAll.length) { section(s, `HL 總表　✔ 有對上　○ 缺資料　△ 關聯弱　✘ 未對上`, 0.6, y, SW - 1.2); addHL(s, y + 0.4, rowsS); }
      } else {
        for (const t of tables) {
          // rows per page from the space left under the summary; first try a tighter row height so a 10–14 item module stays on one page, then paginate (category header repeated on the continuation)
          const chunks = paginate(t, SH - 0.5 - sumY - 0.1);
          chunks.forEach((sl, pg) => { const s = frame(`${MOD[m]} ${t.vt}${chunks.length > 1 ? `（${pg + 1}/${chunks.length}）` : ''}`); addSummary(s); addLights(s, t, sumY, sl); });
        }
        if (fsAll.length) {
          const per = 9;
          for (let i = 0, pg = 0; i < rowsS.length; i += per, pg++) {
            const s = frame(`${MOD[m]} HL 總表${rowsS.length > per ? `（${pg + 1}/${Math.ceil(rowsS.length / per)}）` : ''}`);
            bullets(s, [[{ t: `${fsAll.length} 個 HL`, c: BLUE }, { t: '　✔ 有對上　○ 缺資料　△ 關聯弱　✘ 未對上', c: MUTED }]], 1.0);
            addHL(s, 1.5, rowsS.slice(i, i + per));
          }
        }
      }
      // ================================================================ HL detail pages
      const detail = S.pptDetail || 'auto';
      const picked = detail === 'all' ? fsAll : detail === 'orange' ? fsAll.filter((f) => r.lvOf(f) === 'orange') : fsAll.length <= 4 ? fsAll : fsAll.filter((f) => r.lvOf(f) === 'orange');
      for (const f of picked.slice(0, 12)) {
        const x = f.cell, g = x.group, p = x.cip, it = x.item;
        const m1 = mainFig(f, 300), m2 = partnerFig(f, 300);
        const kr1 = kRows(it.name, g), kw1 = kWidth(kr1, 1.6, 10);
        const figH0 = m2 ? 2.1 : 4.4, rightW = 4.3, figW0 = Math.min(figH0 * 1050 / 400, SW - 0.6 - 0.6 - kw1 - 0.1 - 0.4 - rightW - 0.6);
        const ph = figH0 > 2.5 ? 560 : 400, pw = Math.round(ph * figW0 / figH0);   // PNG drawn at the box's own aspect → never stretched
        const a = await pptFig(m1.fig, pw, ph, 20, 2.2), b = m2 ? await pptFig(m2.fig, pw, ph, 20, 2.2) : null;
        const s = frame(hlTitle(f));
        const oks = okRows(f);
        bullets(s, [
          [{ t: `${hlTitle(f)}，${numLine(f)}`, c: INK }],
          [oks.length ? { t: oks.join('；'), c: BLUE } : { t: '同層／鄰層 inline、機台、yield 皆未對上 → 先補資料再判斷', c: MUTED }],
        ], 1.0, 0.75);
        const top = 1.85, figH = figH0, figW = figW0, kx = 0.6, fx = kx + kw1 + 0.1;
        section(s, `${m1.title}${r.groups.length > 1 ? ` ｜ ${g}` : ''}`, kx, top, fx + figW - kx);
        kTable(s, kx, top + 0.45, kr1, 1.6, 10, Math.min(0.27, (figH - 0.15) / (c.cips.length + 1)));
        s.addImage({ data: a, x: fx, y: top + 0.35, w: figW, h: figH });
        if (b) {
          const y2 = top + 0.35 + figH + 0.25;
          section(s, `${m2.title}${m2.note ? ` ｜ ${m2.note}` : ''}`, kx, y2, fx + figW - kx);
          const relWord = m2.kind === 'corr' ? (/有關聯/.test(m2.note || '') ? '有關聯' : /關聯弱|關聯性不大/.test(m2.note || '') ? '關聯弱' : /未偏移/.test(m2.note || '') ? '未偏移' : '—') : '徑向';
          kTable(s, kx, y2 + 0.45, [{ name: c.baseline, val: 'BSL', color: GREY }, ...c.cips.map((q) => ({ name: q, val: q === p ? relWord : '', color: cipHex(q) }))]);
          s.addImage({ data: b, x: fx, y: y2 + 0.35, w: figW, h: figH });
        }
        // right column: checks + other items of the same group
        const rx = fx + figW + 0.4, rw = SW - rx - 0.6;
        section(s, '建議檢查', rx, top, rw);
        const cks = checkRows(f).slice(0, 7);
        s.addText(cks.map((q, i) => ({ text: `${CKI[q.st] || '·'}  ${q.text}${q.note ? `　${q.note}` : ''}`, options: { fontSize: 11.5, color: q.st === 'no' ? '8C8C8C' : q.st === 'ok' ? INK : '404040', bold: q.st === 'ok', breakLine: i < cks.length - 1, paraSpaceAfter: 5 } })),
          { x: rx, y: top + 0.4, w: rw, h: 2.5, fontFace: FONT, margin: 0, valign: 'top', fit: 'shrink' });
        const others = r.items.filter((q) => q.name !== it.name && (q.kind === m || (m === 'wat' && q.kind === 'yield'))).map((q) => ({ it: q, cell: r.cells[q.name][g][p] })).filter((q) => q.cell && q.cell.level !== 'na');
        others.sort((u, v) => (isAbnL(v.cell.level) - isAbnL(u.cell.level)) || Math.abs(v.cell.k || 0) - Math.abs(u.cell.k || 0));
        if (others.length) {
          section(s, `同組其他 item ｜ ${p} vs ${c.baseline}`, rx, top + 2.85, rw);
          const rowsO = others.slice(0, 6).map((q) => [{ text: short(q.it.name), options: { bold: true } }, { text: shiftTxt(q.cell), options: { color: LVC[q.cell.level], bold: true, align: 'right', fontFace: 'Arial' } }]);
          s.addTable([[{ text: 'item', options: { bold: true, color: MUTED } }, { text: `${p} vs ${c.baseline}`, options: { bold: true, color: MUTED, align: 'right' } }], ...rowsO], { x: rx, y: top + 3.25, w: rw, colW: [rw * 0.6, rw * 0.4], fontFace: FONT, fontSize: 10.5, rowH: 0.25, border: { type: 'solid', pt: 0.5, color: LINE }, margin: 2, autoPage: false });
        }
      }
      // ================================================================ overview trend: abnormal items per group (adaptive 1×1 / 1×2 / 2×2), green items pooled into a 3×3 appendix
      const cells = (list, n) => { const cnt = list.length, cols = cnt === 1 ? 1 : cnt === 2 ? 2 : n, rows = Math.max(1, Math.ceil(Math.min(cnt, n * n) / cols)); return { cols, rows: cnt <= 2 ? 1 : rows }; };
      const grid = async (list, n, title, runs) => {
        const perPage = Math.ceil(list.length / Math.ceil(list.length / (n * n)));   // balanced pages: 37 cells → 8,8,8,8,5 rather than 9,9,9,9,1
        for (let i = 0, pg = 0; i < list.length; i += perPage, pg++) {
          const chunk = list.slice(i, i + perPage), nPg = Math.ceil(list.length / perPage);
          const s = frame(`${title}${nPg > 1 ? `（${pg + 1}/${nPg}）` : ''}`);
          bullets(s, [runs], 1.0, 0.45);
          const { cols, rows } = cells(chunk, n);
          const top = 1.5, gap = 0.2, areaW = SW - 1.2, areaH = SH - top - 0.5;
          const cw = (areaW - gap * (cols - 1)) / cols, ch = Math.min((areaH - gap * (rows - 1)) / rows, cols === 1 ? 4.2 : 3.4);
          const big = cols <= 2, kw = big ? 1.55 : 1.3, fs = big ? 10 : 9;
          for (let k = 0; k < chunk.length; k++) {
            const { it, g } = chunk[k], x0 = 0.6 + (k % cols) * (cw + gap), y0 = top + Math.floor(k / cols) * (ch + gap);
            tb(s, `${short(it.name)}${chunk.some((q) => q.g !== g) || (c.groupCol && list.some((q) => q.g !== chunk[0].g)) ? ` ｜ ${g}` : ''}${unit(it.name) ? `（${unit(it.name)}）` : ''}${it.metric === 'fold' ? '・log' : it.metric === 'rate' ? `・固定值 ${f4(it.target)}` : ''}`, { x: x0, y: y0, w: cw, h: 0.26, fontSize: big ? 12 : 10.5, bold: true, color: INK, fontFace: 'Arial', fit: 'shrink' });
            // K table: fit long condition names by (1) widening up to half the cell, (2) dropping the pcs suffix, (3) shrinking the font — never overlap the chart
            const rh = Math.min(0.27, (ch - 0.36) / kRows(it.name, g).length), maxW = cw * 0.5;
            let kfs = rh < 0.22 ? fs - 1.5 : fs, kr = kRows(it.name, g), kwa = kWidth(kr, kw, kfs);
            if (kwa > maxW) { kr = kRows(it.name, g, false); kwa = kWidth(kr, kw, kfs); }
            while (kwa > maxW && kfs > 7) { kfs -= 0.5; kwa = kWidth(kr, kw, kfs); }
            kwa = Math.min(kwa, maxW);
            kTable(s, x0, y0 + 0.3, kr, kwa, kfs, rh, true);
            const fig = trendFig(it.name, g, 300, { mini: true }); fig.layout.xaxis.title = null;
            const iw0 = cw - kwa - 0.1, ih0 = ch - 0.3;
            // PNG aspect follows the cell (clamped 1.8–3.2 so a single wide chart is not a thin strip), image placed at that aspect → never stretched
            const ph = big ? 350 : 290, pw = big ? Math.round(ph * Math.min(Math.max(iw0 / ih0, 1.8), 3.2)) : 520;
            const png = await pptFig(fig, pw, ph, big ? 17 : 16, big ? 2.4 : 2.2);
            const ratio = pw / ph, iw = Math.min(iw0, ih0 * ratio), ih = iw / ratio;
            s.addImage({ data: png, x: x0 + kwa + 0.1, y: y0 + 0.28, w: iw, h: ih });
          }
        }
      };
      const greens = [];
      for (const g of r.groups) {
        const abn = its.filter((it) => isAbnL(cellWorst(r.cells[it.name][g], m))), grn = its.filter((it) => !isAbnL(cellWorst(r.cells[it.name][g], m)));
        greens.push(...grn.map((it) => ({ it, g })));
        if (!abn.length) continue;
        const gl = c.groupCol ? g : `${c.cips.join('、')} vs ${c.baseline}`;
        const lab = (it) => `${short(it.name)} ${c.cips.filter((p) => isAbnL(r.cells[it.name][g][p].level) || isAbnL(r.cells[it.name][g][p].varLevel)).map((p) => `${c.cips.length > 1 ? p + ' ' : ''}${shiftTxt(r.cells[it.name][g][p])}`).join('、')}`;
        const o = abn.filter((it) => cellWorst(r.cells[it.name][g], m) === 'orange'), y = abn.filter((it) => cellWorst(r.cells[it.name][g], m) === 'yellow');
        await grid(abn.map((it) => ({ it, g })), 2, `${MOD[m]} 總覽 trend${c.groupCol ? ` ｜ ${g}` : ''}`, [{ t: `${gl}　` }, { t: [...o, ...y].map(lab).join('、'), c: BLUE }]);
      }
      if (greens.length) await grid(greens, 3, `${MOD[m]} 總覽 trend（附錄：綠燈 item）`, [{ t: `綠燈 item ${greens.length} 格，全部 within 門檻`, c: BLUE }]);
    }
    // ================================================================ conclusions
    {
      const s = frame('結論');
      const items = [];
      for (const m of mods) {
        const cnt = r.cnt[m], fs = r.findings[m];
        items.push([{ t: `${MOD[m]}：` }, { t: `橘 ${cnt.orange}、黃 ${cnt.yellow}、綠 ${cnt.green}`, c: BLUE }, { t: fs.length ? `　${fs.slice(0, 3).map((f) => `${hlTitle(f)}${okRows(f).length ? `（${okRows(f)[0]}）` : ''}`).join('；')}` : '　CIP 與 BSL match' }]);
      }
      bullets(s, items, 1.1, 2.4);
      let y = 3.7;
      for (const m of mods) {
        const fs = r.findings[m]; if (fs.length < 1) continue;
        const ck = fs.map((f) => checkRows(f).filter((q) => q.st !== 'ok').map((q) => `${CKI[q.st] || '·'} ${q.text}`));
        const common = fs.length > 1 ? ck[0].filter((t) => ck.every((a2) => a2.includes(t))) : ck[0];
        if (!common.length) continue;
        section(s, `${MOD[m]} 下一步（全部 HL 共同）`, 0.6, y, SW - 1.2);
        tb(s, common.slice(0, 5).join('　'), { x: 0.6, y: y + 0.38, w: SW - 1.2, h: 0.5, fontSize: 12, color: INK, fit: 'shrink' }); y += 1.0;
      }

    }
    return pptx;
  }


  // ================================================================ knowledge base page
  const KBF = [['id', 'ID（英文代號）'], ['label', '名稱'], ['kind', '種類 wat／inline／yield'], ['metric', '指標 k／fold／rate'], ['bad', '壞的方向 up／down／空白'], ['name', '欄名樣式（; 分隔，* 任意、? 一字、# 數字）'], ['unit', '單位樣式'],
    ['up_mean', '偏高的意義'], ['up_causes', '偏高可能原因（一行一條）'], ['up_checks', '偏高建議檢查（一行一條，{L} = 層別）'], ['down_mean', '偏低的意義'], ['down_causes', '偏低可能原因'], ['down_checks', '偏低建議檢查'],
    ['pairs', '配對 inline 類別（例 thk:-;cd:-）'], ['source', '來源（FA 編號、文獻）'], ['note', '備註'], ['author', '作者'], ['date', '日期']];
  const LISTF = ['up_causes', 'up_checks', 'down_causes', 'down_checks'];
  const kbOverlay = () => App.store.get('rpt-kb', null) || { version: '', author: '', date: '', rules: [] };
  function kbSave(ov) {
    ov.date = new Date().toISOString().slice(0, 10);
    App.store.set('rpt-kb', ov);
    RU.load(App.RULES_BASE, ov.rules.length ? ov : null);
    if (S.cfg) {   // re-classify columns the user has not set by hand, then recompute
      S.cfg.items.forEach((it) => { if (!it.userCat) { const k = RU.classify(it.name); it.cat = k.cat; it.conf = k.conf; E.itemSetup(it, S.ds.rows); } });
      if (S.res) generate();
    }
    renderKB();
  }
  function renderKB() {
    const el = $('kb'), ov = kbOverlay(), rules = RU.RULES;
    const dry = S.ds ? RU.dryRun(S.ds.columns.filter((c) => c.type === 'number').map((c) => c.name)) : null;
    const editing = S.kbEdit;
    el.innerHTML = `<div class="kb-bar">
        <div><b>${esc(RU.kbVersion())}</b><span class="muted small">　${ov.rules.length ? `fab 層更新：${esc(ov.date || '')}${ov.author ? `（${esc(ov.author)}）` : ''}` : ''}</span></div>
        <span class="spacer"></span>
        <button class="btn sm" data-kb="new">＋ 新增規則</button>
        <button class="btn sm" data-kb="imp">匯入 JSON／Excel</button>
        <button class="btn sm" data-kb="xlsx">匯出 Excel</button>
        <button class="btn sm" data-kb="json">匯出 JSON</button>
        <button class="btn sm" data-kb="tpl" title="空白的 Excel 公版，一列一條規則">下載公版</button>
        <button class="btn sm" data-kb="clear" ${ov.rules.length ? '' : 'disabled'}>清除 fab 層</button></div>
      <div class="muted small" style="margin:6px 0 10px">欄名樣式用萬用字元：<code>*</code> 任意、<code>?</code> 一個字、<code>#</code> 一個數字，多個樣式用 <code>;</code> 分隔；沒有 * 的樣式會以整個名稱或名稱中的一個單字比對。<b>命中欄位</b>一欄顯示目前匯入資料中哪些欄位會套用這條規則${S.ds ? '' : '（匯入資料後才會顯示）'}。點一列可編輯；基礎層規則編輯後會以 fab 層覆蓋。</div>
      <table class="kbt"><thead><tr><th>層</th><th>ID</th><th>名稱</th><th>種類</th><th>指標</th><th>欄名樣式</th><th>單位</th><th>偏高 → 意義</th><th>偏低 → 意義</th><th>配對</th><th>命中欄位</th><th>來源</th><th></th></tr></thead><tbody>
        ${rules.map((r) => { const hits = dry ? dry[r.id] || [] : null; return `<tr class="${r.enabled ? '' : 'off'} ${editing === r.id ? 'on' : ''}" data-rid="${esc(r.id)}"><td><span class="tag ${r.layer === 'fab' ? 'fab' : ''}">${r.layer === 'fab' ? 'fab' : '基礎'}</span></td><td><b>${esc(r.id)}</b></td><td>${esc(r.label)}</td><td>${esc(r.kind)}</td><td>${esc(r.metric || 'k')}</td><td class="mono">${esc(r.name)}</td><td class="mono">${esc(r.unit)}</td><td>${esc(r.up_mean)}</td><td>${esc(r.down_mean)}</td><td class="mono">${esc(r.pairs)}</td><td>${hits == null ? '<span class="muted">—</span>' : hits.length ? hits.map((h) => `<span class="chip tiny ${h.conf < 0.7 ? 'warn' : ''}" title="信心 ${h.conf}">${esc(short(h.col))}</span>`).join(' ') : (r.id === 'other' ? '' : '<span class="muted">沒有命中</span>')}</td><td class="small">${esc(r.source || '')}</td><td>${r.enabled ? '' : '<span class="tag warn">停用</span>'}</td></tr>`; }).join('')}
      </tbody></table>
      <div id="kbForm"></div>`;
    el.querySelectorAll('tr[data-rid]').forEach((t) => (t.onclick = () => { S.kbEdit = t.dataset.rid; renderKB(); $('kbForm').scrollIntoView({ block: 'nearest' }); }));
    el.querySelector('[data-kb=new]').onclick = () => { S.kbEdit = '__new__'; renderKB(); $('kbForm').scrollIntoView({ block: 'nearest' }); };
    el.querySelector('[data-kb=imp]').onclick = () => $('kbFile').click();
    el.querySelector('[data-kb=json]').onclick = () => App.download(`BEOL_rules_${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ version: ov.version || RU.KB.base.version, author: ov.author || '', date: new Date().toISOString().slice(0, 10), rules: RU.exportRows() }, null, 2), 'application/json');
    el.querySelector('[data-kb=xlsx]').onclick = () => kbExcel(RU.exportRows(), 'BEOL_rules');
    el.querySelector('[data-kb=tpl]').onclick = () => kbExcel([Object.fromEntries(KBF.map(([k]) => [k, '']))], 'BEOL_rules_template', true);
    el.querySelector('[data-kb=clear]').onclick = () => { if (confirm('清除這台電腦的 fab 層規則，回到基礎層？')) { App.store.set('rpt-kb', null); S.kbEdit = null; kbSave({ version: '', author: '', date: '', rules: [] }); } };
    if (editing) renderKBForm(editing);
  }
  function renderKBForm(id) {
    const host = $('kbForm'), isNew = id === '__new__';
    const r = isNew ? RU.normRule({ id: '', kind: 'wat', metric: 'k', enabled: true }) : RU.RULES.find((x) => x.id === id);
    if (!r) { host.innerHTML = ''; return; }
    const f = (k, lab) => LISTF.includes(k)
      ? `<label class="kbf wide"><span>${esc(lab)}</span><textarea data-f="${k}" rows="3">${esc(r[k].join('\n'))}</textarea></label>`
      : ['kind', 'metric', 'bad'].includes(k)
        ? `<label class="kbf"><span>${esc(lab)}</span><select data-f="${k}">${{ kind: ['wat', 'inline', 'yield'], metric: ['k', 'fold', 'rate'], bad: ['', 'up', 'down'] }[k].map((v) => `<option ${r[k] === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`
        : `<label class="kbf ${['name', 'unit', 'up_mean', 'down_mean', 'source', 'note'].includes(k) ? 'wide' : ''}"><span>${esc(lab)}</span><input data-f="${k}" value="${esc(r[k] ?? '')}" ${k === 'id' && !isNew ? 'readonly' : ''}></label>`;
    host.innerHTML = `<div class="kb-form"><h3>${isNew ? '新增規則（fab 層）' : `編輯 ${esc(r.id)}${r.layer === 'base' ? '（儲存後成為 fab 層覆蓋）' : '（fab 層）'}`}</h3>
      <div class="kb-grid">${KBF.map(([k, lab]) => f(k, lab)).join('')}
        <label class="kbf"><span>啟用</span><select data-f="enabled"><option value="true" ${r.enabled ? 'selected' : ''}>是</option><option value="false" ${r.enabled ? '' : 'selected'}>否（停用）</option></select></label></div>
      <div class="kb-test" id="kbTest"></div>
      <div class="go"><button class="btn primary" data-kbf="save">儲存到 fab 層</button><button class="btn" data-kbf="test">試算：哪些欄位會命中</button>${!isNew && r.layer === 'fab' ? '<button class="btn" data-kbf="del">刪除這條 fab 規則</button>' : ''}<button class="btn" data-kbf="cancel">取消</button></div></div>`;
    const read = () => { const o = {}; host.querySelectorAll('[data-f]').forEach((x) => (o[x.dataset.f] = x.value)); o.enabled = o.enabled !== 'false'; return RU.normRule(o); };
    host.querySelector('[data-kbf=test]').onclick = () => {
      const o = read(), c = RU.compileRule(o);
      if (!S.ds) { $('kbTest').innerHTML = '<span class="muted">先匯入資料才能試算。</span>'; return; }
      const cols = S.ds.columns.filter((x) => x.type === 'number').map((x) => x.name);
      const hit = cols.filter((n) => { const { short: sh, unit: u } = RU.parseName(n); return (c.name && c.name.test(sh)) || (c.unit && u && c.unit.test(u)); }).map((n) => { const { short: sh, unit: u } = RU.parseName(n); const nm = c.name && c.name.test(sh), um = c.unit && u && c.unit.test(u); return `<span class="chip tiny ${nm && um ? '' : 'warn'}">${esc(sh)}${um ? '' : '（單位不符）'}${nm ? '' : '（只有單位符合）'}</span>`; });
      $('kbTest').innerHTML = hit.length ? `會命中 ${hit.length} 個欄位：${hit.join(' ')}` : '<span class="muted">目前資料沒有欄位會命中這條規則。</span>';
    };
    host.querySelector('[data-kbf=save]').onclick = () => {
      const o = read();
      if (!/^[a-z][a-z0-9_]*$/i.test(o.id)) { App.toast('ID 請用英文、數字、底線，例如 lk_tv', 'err'); return; }
      if (!o.label) o.label = o.id;
      if (!o.author) o.author = 'fab';
      o.date = new Date().toISOString().slice(0, 10);
      const ov = kbOverlay(), i = ov.rules.findIndex((x) => x.id === o.id);
      if (i >= 0) ov.rules[i] = o; else ov.rules.push(o);
      S.kbEdit = o.id; kbSave(ov); App.toast(`已儲存規則 ${o.id} 到 fab 層`, 'ok');
    };
    const del = host.querySelector('[data-kbf=del]');
    if (del) del.onclick = () => { const ov = kbOverlay(); ov.rules = ov.rules.filter((x) => x.id !== r.id); S.kbEdit = null; kbSave(ov); };
    host.querySelector('[data-kbf=cancel]').onclick = () => { S.kbEdit = null; renderKB(); };
  }
  function kbExcel(rows, name, template) {
    const head = [...KBF.map(([k]) => k), 'enabled', 'layer'];
    const zh = [...KBF.map(([, l]) => l), '啟用 true／false', '層（匯入時忽略）'];
    const data = [head, zh, ...rows.map((r) => head.map((k) => (k === 'enabled' ? (r.enabled === false ? 'false' : 'true') : r[k] ?? '')))];
    const ws = XLSX.utils.aoa_to_sheet(template ? data.slice(0, 2) : data);
    ws['!cols'] = head.map((k) => ({ wch: LISTF.includes(k) ? 46 : k === 'name' ? 34 : 16 }));
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'rules');
    XLSX.writeFile(wb, `${name}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  }
  async function kbImport(file) {
    try {
      let rules = [], meta = {};
      if (/\.json$/i.test(file.name)) { const j = JSON.parse(await file.text()); rules = j.rules || j; meta = j; }
      else {
        const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
        const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
        const head = aoa[0].map((h) => String(h).trim());
        const body = aoa.slice(1).filter((row) => row.some((v) => v !== '') && !(String(row[0]).includes('英文') && String(row[1]).includes('名稱')));   // skip the Chinese helper row
        rules = body.map((row) => Object.fromEntries(head.map((h, i) => [h, row[i]])));
      }
      rules = rules.filter((r) => r.id && String(r.id).trim()).map((r) => RU.normRule(r));
      if (!rules.length) { App.toast('檔案裡沒有規則（需要 id 欄）', 'err'); return; }
      // rules identical to the base layer are not stored as overrides
      const baseMap = new Map((App.RULES_BASE.rules || []).map((b) => [b.id, RU.canon(b)]));
      const changed = rules.filter((r) => baseMap.get(r.id) !== RU.canon(r));
      const ov = kbOverlay();
      changed.forEach((r) => { const i = ov.rules.findIndex((x) => x.id === r.id); if (i >= 0) ov.rules[i] = r; else ov.rules.push(r); });
      ov.version = meta.version || ov.version || ''; ov.author = meta.author || ov.author || '';
      S.kbEdit = null; kbSave(ov);
      App.toast(`匯入 ${rules.length} 條，其中 ${changed.length} 條與基礎層不同，已放入 fab 層`, 'ok');
    } catch (e) { console.error(e); App.toast(`知識庫匯入失敗：${e.message}`, 'err'); }
  }

  // ================================================================ copy
  const checkTxt = (f) => checkRows(f).map((r) => `${CKI[r.st] || '·'} ${r.text}${r.note ? `（${r.note}）` : ''}`);
  const summary = () => E.summaryText(S.res, S.cfg, { file: S.file, factor: factorVerdict, causes: causeTxt, checks: checkTxt, kbOn: S.kbOn }, S.mode);
  async function copySummary() {
    const txt = summary();
    try { await navigator.clipboard.writeText(txt); }
    catch (e) {
      const ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove();
    }
    App.toast('已複製結論文字，可以直接貼到 mail 或 chat', 'ok');
  }

  App.rptUI = { applyVis, visInit, openColorPop, renderPrep, applyPrep, prepPending, crossChecks, factorVerdict, figPng, trendFig, mainFig, partnerFig, checkRows, loadFile, linkFile, unlink, openToolWin, checkHint, generate, showTab, setMode, exportHtml, exportPpt, buildHtml, buildPpt, buildPptStack, exportPptStack, stackLayout, qStats, qFig, renderQuantile, sortLayer, seqTicks, summary, openCell, openCorrWin, closeAllWins, selectHL, wins: WM, kbImport, kbSave, kbOverlay };
})();
