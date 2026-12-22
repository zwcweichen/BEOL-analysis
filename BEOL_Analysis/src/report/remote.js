/* remote.js — desktop edition. When this page is served by the local Python app (http://127.0.0.1:port) the file is read and
 * aggregated by Python (no browser memory limit); the rest of the UI is the same code as the HTML tool.
 * Opened as a plain file (file://) this script does nothing and the tool behaves exactly as before. */
(function () {
  'use strict';
  const App = window.App, E = App.rptEngine, I = App.importer;
  const R = (App.remote = { on: false, native: false, key: window.__BEOL_KEY__ || '' });
  if (!R.key || !/^https?:$/.test(location.protocol)) return;
  R.on = true;

  const hdr = () => ({ 'X-BEOL-Key': R.key });
  const api = async (path, body) => {
    const r = await fetch(path, { method: 'POST', headers: hdr(), body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(j.error || r.statusText);
    return j;
  };
  const poll = async (id, onStage) => {
    let fails = 0;
    for (;;) {
      let j;
      try { const r = await fetch('/api/job?id=' + id, { headers: hdr(), cache: 'no-store' }); j = await r.json(); }
      catch (e) { if (++fails > 20) throw new Error('與本機服務的連線中斷（' + e.message + '）'); await new Promise((res) => setTimeout(res, 500)); continue; }
      fails = 0;
      if (j.state === 'done') return j.result;
      if (j.state === 'error') throw new Error(j.error);
      if (!j.state && j.error) throw new Error(j.error);
      if (onStage) await onStage(j.stage, j.pct);
      await new Promise((res) => setTimeout(res, 150));
    }
  };
  /** browser mode (no native path): stream the file to the local server with progress */
  const upload = (file, onPct) => new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/upload?name=' + encodeURIComponent(file.name));
    x.setRequestHeader('X-BEOL-Key', R.key);
    x.upload.onprogress = (e) => { if (e.lengthComputable && onPct) onPct(e.loaded / e.total); };
    x.onload = () => { try { const j = JSON.parse(x.responseText); if (x.status >= 400 || j.error) reject(new Error(j.error || x.statusText)); else resolve(j); } catch (e) { reject(e); } };
    x.onerror = () => reject(new Error('無法連到本機服務'));
    x.send(file);
  });
  const utcToLocal = (ms) => { const d = new Date(ms); return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()); };

  /** replaces E.load: same result shape { src, ds, siteDs } */
  const remoteLoad = async (file, sheet, onStage) => {
    const st = async (s, p) => { if (onStage) await onStage(s, p); };
    let path = file.remotePath;   // dropped files have no path the server may read → they are streamed to it instead
    if (!path) { await st('read', 0); path = (await upload(file, (p) => st('read', p))).path; }
    file.remotePath = path;
    await st('parse', null);
    let op = await poll((await api('/api/open', { path, sheet, pick: !!file.repick })).job, (stage, pct) => st('parse', pct));
    let picked = null;
    if (op.pick) {   // very large sheet: choose the columns to load, then read only those
      const busyEl = document.getElementById('busy'); if (busyEl) busyEl.hidden = true;
      const sel = await pickColumns(file, op.pick);
      if (!sel) { const e = new Error('已取消匯入'); e.cancelled = true; throw e; }
      picked = { total: op.pick.nCols, chosen: sel.length, rows: op.pick.nRows };
      await st('parse', 0);
      op = await poll((await api('/api/open', { path, sheet: op.pick.sheet, cols: sel, headerRow: op.pick.headerRow })).job, (stage, pct) => st('parse', pct));
    }
    file.repick = false;
    await st('table', null);
    // header row / column types / roles: the same JS importer, run on the first rows; exact counts come from Python
    const src = I.createSource({ name: file.name }, { SheetNames: op.sheets, aoa: { [op.sheet]: op.head } });
    src.headerRow = 0; src.skipRows = 0;   // Python already cut the table at its header row
    const stt = await api('/api/stats', {});
    src.remote = { nRows: stt.nRows, stats: stt.stats, path, nRowsRaw: op.nRowsRaw, size: op.size, picked };
    I.buildColumns(src);
    const defs = {
      sheet: op.sheet, headerRow: src.headerRow, skipRows: src.skipRows || 0, format: src.format, name: src.name,
      invalidAbs: App.state.settings.invalidAbs, blocks: (src.blocks || []).map((b) => ({ name: b.name, agg: b.agg })),
      columns: src.columns.map((c) => ({ idx: c.idx, name: c.name, type: c.type, role: c.role, block: c.block || '' })),
    };
    const res = await poll((await api('/api/build', defs)).job, (stage, pct) => st('table', pct));
    const toDs = (P) => {   // column-oriented payload → row objects
      const names = P.columns.map((c) => c.name), isDt = P.columns.map((c) => c.type === 'datetime');
      const cols = names.map((n, k) => (isDt[k] ? P.data[n].map((v) => (v == null ? null : utcToLocal(v))) : P.data[n]));
      const rows = new Array(P.n);
      for (let i = 0; i < P.n; i++) { const o = {}; for (let k = 0; k < names.length; k++) o[names[k]] = cols[k][i]; rows[i] = o; }
      return { id: App.uid('ds'), name: P.name, kind: P.kind || 'wafer', sourceId: src.id, columns: P.columns, rows };
    };
    const ds = toDs(res.ds), rows = ds.rows;
    const dsSite = res.dsSite ? toDs(res.dsSite) : null;   // wafer × site table for "by Site value" (long data)
    App.state.datasets = [ds];
    for (const [item, sp] of Object.entries(res.specs || {})) {
      const ex = App.state.specs[item];
      if (!ex || ex.from !== 'manual') App.state.specs[item] = { unit: sp.unit ?? ex?.unit ?? '', lsl: sp.lsl ?? null, target: sp.target ?? null, usl: sp.usl ?? null, from: src.name };
    }
    const wiw = new Map();
    for (const [item, arr] of Object.entries(res.wiw || {})) {
      const m = new Map();
      for (let i = 0; i < arr.length; i++) if (arr[i] != null) m.set(rows[i][res.wiwKey], arr[i]);
      if (m.size) wiw.set(item, m);
    }
    src.remote.info = res.info;
    if (res.info && res.info.longFallback) { src.format = 'wide'; src.longFallback = res.info.longFallback; }
    const siteDs = wiw.size ? [{ id: App.uid('ds'), name: 'within-wafer σ (python)', kind: 'site', columns: [], rows: [], wiw }] : [];
    if (res.info && res.info.siteNote) App.toast(res.info.siteNote, 'err', 7000);
    return { src, ds, siteDs, dsSite };
  };
  // ---------------------------------------------------------------- column picker for very large sheets
  const esc = App.esc;
  const KIND = { number: '數值', datetime: '時間', text: '文字', empty: '（樣本無值）' };
  const selKey = (file) => 'rpt-cols:' + file.name;
  function pickColumns(file, info) {
    return new Promise((resolve) => {
      const cols = info.columns, saved = App.store.get(selKey(file), null);
      const on = new Set(saved && saved.length ? cols.filter((c) => saved.includes(c.name)).map((c) => c.idx) : cols.filter((c) => c.pre).map((c) => c.idx));
      if (!on.size) cols.filter((c) => c.pre).forEach((c) => on.add(c.idx));
      const groups = [...new Set(cols.map((c) => c.group).filter(Boolean))];
      const f = { q: '', kind: 'all', group: '' };
      const wrap = document.createElement('div'); wrap.className = 'cpick-back';
      wrap.innerHTML = `<div class="cpick" role="dialog" aria-label="選擇要載入的欄位">
        <div class="cp-h"><b>選擇要載入的欄位</b><span class="muted small">${esc(file.name)} · ${esc(info.sheet)} · ${info.nRows.toLocaleString()} 列 × ${info.nCols.toLocaleString()} 欄</span></div>
        <div class="cp-note">這張表很大，只載入分析會用到的欄位。已預先勾選 Wafer／Lot、數值（量測 item）與時間欄；<b>比較欄（condition）與分組欄請確認有勾選</b>${info.condHint ? '（符合條件的文字欄太多，沒有自動勾選，請用搜尋找出來）' : ''}。型別由平均抽樣的 ${info.sampleRows.toLocaleString()} 列判斷。</div>
        <div class="cp-bar"><input type="search" id="cpQ" placeholder="搜尋欄名…（空白分隔＝同時符合）" autocomplete="off">
          <span class="seg sm" id="cpKind">${[['all', '全部'], ['number', '數值'], ['datetime', '時間'], ['text', '文字'], ['on', '已勾選']].map(([k, l]) => `<button data-k="${k}" class="${k === 'all' ? 'on' : ''}">${l}</button>`).join('')}</span>
          ${groups.length ? `<select id="cpGroup" class="sm"><option value="">全部群組</option><option value="-">（無群組）</option>${groups.map((g) => `<option>${esc(g)}</option>`).join('')}</select>` : ''}
          <span class="spacer"></span><button class="btn sm" id="cpAll">勾選目前顯示的</button><button class="btn sm" id="cpNone">取消目前顯示的</button></div>
        <div class="cp-list" id="cpList"></div>
        <div class="cp-f"><span id="cpCnt"></span><span class="spacer"></span><button class="btn" id="cpCancel">取消</button><button class="btn primary" id="cpOk">載入勾選的欄位</button></div></div>`;
      document.body.appendChild(wrap);
      const $ = (id) => wrap.querySelector('#' + id), list = $('cpList');
      const shown = () => { const qs = f.q.toLowerCase().split(/\s+/).filter(Boolean); return cols.filter((c) => (f.kind === 'all' || (f.kind === 'on' ? on.has(c.idx) : c.kind === f.kind)) && (!f.group || (f.group === '-' ? !c.group : c.group === f.group)) && qs.every((q) => c.name.toLowerCase().includes(q))); };
      const count = () => { const cells = on.size * info.nRows; $('cpCnt').innerHTML = `已勾選 <b>${on.size.toLocaleString()}</b> / ${cols.length.toLocaleString()} 欄 · 約 ${(cells / 1e6).toFixed(1)} 百萬格${cells > 6e7 ? ' <span class="warn">（超過 60 百萬格，請減少）</span>' : ''}`; $('cpOk').disabled = !on.size || cells > 6e7; };
      const MAXSHOW = 600;
      const draw = () => { const s = shown(); list.innerHTML = s.slice(0, MAXSHOW).map((c) => `<label class="cp-row ${on.has(c.idx) ? 'on' : ''}"><input type="checkbox" data-i="${c.idx}" ${on.has(c.idx) ? 'checked' : ''}><span class="n" title="${esc(c.name)}">${esc(c.name)}</span><span class="k k-${c.kind}">${KIND[c.kind]}</span><span class="fl" title="抽樣中有值的比例">${Math.round(c.fill * 100)}%</span><span class="s">${esc(c.sample.join('、'))}</span></label>`).join('') + (s.length > MAXSHOW ? `<div class="muted small" style="padding:8px 12px">另有 ${(s.length - MAXSHOW).toLocaleString()} 欄符合，請用搜尋縮小範圍（「勾選目前顯示的」會包含全部 ${s.length.toLocaleString()} 欄）</div>` : '') || '<div class="muted small" style="padding:14px">沒有符合的欄位</div>'; count(); };
      list.addEventListener('change', (e) => { const i = +e.target.dataset.i; e.target.checked ? on.add(i) : on.delete(i); e.target.closest('.cp-row').classList.toggle('on', e.target.checked); count(); });
      $('cpQ').addEventListener('input', (e) => { f.q = e.target.value; draw(); });
      $('cpKind').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; f.kind = b.dataset.k; wrap.querySelectorAll('#cpKind button').forEach((x) => x.classList.toggle('on', x === b)); draw(); });
      if ($('cpGroup')) $('cpGroup').onchange = (e) => { f.group = e.target.value; draw(); };
      $('cpAll').onclick = () => { shown().forEach((c) => on.add(c.idx)); draw(); };
      $('cpNone').onclick = () => { shown().forEach((c) => on.delete(c.idx)); draw(); };
      const close = (v) => { document.removeEventListener('keydown', key, true); wrap.remove(); resolve(v); };
      const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
      document.addEventListener('keydown', key, true);
      $('cpCancel').onclick = () => close(null);
      $('cpOk').onclick = () => { const sel = cols.filter((c) => on.has(c.idx)); App.store.set(selKey(file), sel.map((c) => c.name)); close(sel.map((c) => c.idx)); };
      draw(); $('cpQ').focus();
    });
  }
  /** setup page: choose the columns again for the current file */
  R.repick = () => { const S = App.rpt; if (S && S._file && S.loadFile) { S._file.repick = true; S.loadFile(S._file, S.src && S.src.sheet); } };

  const origLoad = E.load;
  /** small files keep the original in-browser path (every site-level feature: by-site grain, radial profile); large ones go to Python */
  R.bigBytes = 8 * 1048576;
  R.force = new URLSearchParams(location.search).get('engine');   // ?engine=py | js (tests)
  const usePython = (file) => R.force === 'py' || (R.force !== 'js' && (file.size == null || file.size >= R.bigBytes));
  const asFile = async (file) => {
    if (file instanceof File) return file;
    if (!file._f) { const r = await fetch('/api/file?path=' + encodeURIComponent(file.remotePath), { headers: hdr() }); if (!r.ok) throw new Error('無法讀取檔案'); file._f = new File([await r.blob()], file.name); }
    return file._f;
  };
  E.load = async (file, sheet, onStage) => {
    if (!R.on) return origLoad(file, sheet, onStage);
    if (usePython(file)) return remoteLoad(file, sheet, onStage);
    // small file: in-browser path first; if the browser cannot parse it (a small .xlsx can still unpack into a huge sheet) hand it to Python
    try { return await origLoad(await asFile(file), sheet, onStage); }
    catch (e) { if (R.force === 'js') throw e; console.warn('in-browser read failed, switching to the Python engine:', e); return remoteLoad(file, sheet, onStage); }
  };

  // native file dialog (pywebview): the input's own click opens Windows' dialog; the path goes to Python, the file never passes through the browser
  const input = document.getElementById('file');
  if (input) input.addEventListener('click', async (e) => {
    if (!R.native) return;
    e.preventDefault(); e.stopPropagation();
    try {
      const f = await api('/api/pick');
      if (f && f.path && App.rpt && App.rpt.loadFile) App.rpt.loadFile({ name: f.name, size: f.size, remotePath: f.path });
    } catch (err) { App.toast('無法開啟檔案：' + err.message, 'err'); }
  }, true);

  // ---------------------------------------------------------------- exports: save next to the exe
  // The embedded window does not offer browser downloads, so PPT / HTML / xlsx / json exports (all of them end in <a download>.click()) are sent
  // to the local server, which writes the file beside the program and reports the path.
  const saving = new WeakSet();
  const saveLink = async (a) => {
    const name = a.download || 'export.dat';
    try {
      const blob = await (await fetch(a.href)).blob();
      const r = await fetch('/api/save?name=' + encodeURIComponent(name), { method: 'POST', headers: hdr(), body: blob });
      const j = await r.json();
      if (!r.ok || j.error) throw new Error(j.error || r.statusText);
      R.lastSaved = j.path;
      const host = document.getElementById('toasts');
      if (host) {
        const el = document.createElement('div'); el.className = 'toast ok saved'; el.style.cursor = 'pointer'; el.title = '點一下開啟所在資料夾';
        el.innerHTML = `已匯出 <b>${esc(j.name)}</b><br><span style="opacity:.85;font-size:12px">${esc(j.folder)}　▸ 點一下開啟資料夾</span>`;
        el.onclick = () => api('/api/reveal', { path: j.path }).catch(() => {});
        host.appendChild(el); setTimeout(() => el.classList.add('hide'), 9000); setTimeout(() => el.remove(), 9600);
      }
    } catch (e) { App.toast('匯出失敗：' + e.message, 'err', 8000); }
  };
  const isExport = (a) => a && a.tagName === 'A' && a.hasAttribute('download') && /^(blob:|data:)/.test(a.href || '');
  const nativeClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (isExport(this)) { if (!saving.has(this)) { saving.add(this); saveLink(this); } return; } return nativeClick.apply(this, arguments); };
  document.addEventListener('click', (e) => { const a = e.target && e.target.closest ? e.target.closest('a[download]') : null; if (isExport(a)) { e.preventDefault(); if (!saving.has(a)) { saving.add(a); saveLink(a); } } }, true);

  fetch('/api/ping', { cache: 'no-store' }).then((r) => r.json()).then((j) => { R.native = !!j.native; }).catch(() => {});
  setInterval(() => fetch('/api/ping', { cache: 'no-store' }).catch(() => {}), 15000);
})();
