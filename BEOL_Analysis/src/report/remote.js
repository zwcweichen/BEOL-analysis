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
    for (;;) {
      const r = await fetch('/api/job?id=' + id, { headers: hdr(), cache: 'no-store' });
      const j = await r.json();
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
    const op = await poll((await api('/api/open', { path, sheet })).job, (stage, pct) => st('parse', pct));
    await st('table', null);
    // header row / column types / roles: the same JS importer, run on the first rows; exact counts come from Python
    const src = I.createSource({ name: file.name }, { SheetNames: op.sheets, aoa: { [op.sheet]: op.head } });
    src.headerRow = 0; src.skipRows = 0;   // Python already cut the table at its header row
    const stt = await api('/api/stats', {});
    src.remote = { nRows: stt.nRows, stats: stt.stats, path, nRowsRaw: op.nRowsRaw, size: op.size };
    I.buildColumns(src);
    const defs = {
      sheet: op.sheet, headerRow: src.headerRow, skipRows: src.skipRows || 0, format: src.format, name: src.name,
      invalidAbs: App.state.settings.invalidAbs, blocks: (src.blocks || []).map((b) => ({ name: b.name, agg: b.agg })),
      columns: src.columns.map((c) => ({ idx: c.idx, name: c.name, type: c.type, role: c.role, block: c.block || '' })),
    };
    const res = await poll((await api('/api/build', defs)).job, (stage, pct) => st('table', pct));
    const P = res.ds, names = P.columns.map((c) => c.name), isDt = P.columns.map((c) => c.type === 'datetime');
    const cols = names.map((n, k) => (isDt[k] ? P.data[n].map((v) => (v == null ? null : utcToLocal(v))) : P.data[n]));
    const rows = new Array(P.n);
    for (let i = 0; i < P.n; i++) { const o = {}; for (let k = 0; k < names.length; k++) o[names[k]] = cols[k][i]; rows[i] = o; }
    const ds = { id: App.uid('ds'), name: P.name, kind: 'wafer', sourceId: src.id, columns: P.columns, rows };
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
    const siteDs = wiw.size ? [{ id: App.uid('ds'), name: 'within-wafer σ (python)', kind: 'site', columns: [], rows: [], wiw }] : [];
    return { src, ds, siteDs };
  };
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
  E.load = async (file, sheet, onStage) => (R.on && usePython(file) ? remoteLoad(file, sheet, onStage) : origLoad(await asFile(file), sheet, onStage));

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

  fetch('/api/ping', { cache: 'no-store' }).then((r) => r.json()).then((j) => { R.native = !!j.native; }).catch(() => {});
  setInterval(() => fetch('/api/ping', { cache: 'no-store' }).catch(() => {}), 15000);
})();
