"""Local HTTP API (127.0.0.1 only) + the report HTML. Long steps run as jobs the page polls for progress."""
from __future__ import annotations

import json
import os
import secrets
import sys
import tempfile
import threading
import time
import traceback
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import __version__, data, build as B


def _default(o):
    """values json cannot write as they are (numpy scalars, dates, sets…)"""
    import datetime as _dt
    if hasattr(o, "item"):          # numpy scalar
        return o.item()
    if isinstance(o, (_dt.datetime, _dt.date, _dt.time)):
        return o.isoformat(sep=" ") if isinstance(o, _dt.datetime) else o.isoformat()
    if isinstance(o, (set, tuple)):
        return list(o)
    return str(o)


def _clean(o):
    """NaN / ±inf → null (JSON has no such numbers)"""
    if isinstance(o, float):
        return o if o == o and o not in (float("inf"), float("-inf")) else None
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    return o


def to_json(obj) -> bytes:
    try:
        return json.dumps(obj, ensure_ascii=False, allow_nan=False, default=_default).encode("utf-8")
    except ValueError:
        return json.dumps(_clean(obj), ensure_ascii=False, allow_nan=False, default=_default).encode("utf-8")


class Job:
    def __init__(self):
        self.id = uuid.uuid4().hex[:12]
        self.state, self.stage, self.pct, self.result, self.error = "run", "", None, None, None
        self.body = None   # encoded final answer, kept until the next job starts so a repeated request gets the same answer


class State:
    """one loaded sheet at a time (raw strings); the rest is rebuilt on demand"""
    def __init__(self, html: bytes, picker=None):
        self.html, self.picker = html, picker
        self.token = secrets.token_urlsafe(16)
        self.native = False
        base = os.path.dirname(sys.executable) if getattr(sys, "frozen", False) else os.getcwd()
        self.out_dirs = [base, os.path.join(os.path.expanduser("~"), "Downloads")]   # exports: next to the exe; Downloads if that folder is read-only
        self.allowed: set[str] = set()   # paths the user picked / uploaded — the only files the API will read
        self.raw: data.RawSheet | None = None
        self.jobs: dict[str, Job] = {}
        self.tmp = tempfile.mkdtemp(prefix="beol_")
        self.last_ping = time.time()
        self.lock = threading.Lock()

    def run_job(self, fn):
        job = Job()
        for k in [k for k, j in self.jobs.items() if j.state != "run"]:   # finished jobs are only dropped here, never while their answer is being sent
            self.jobs.pop(k, None)
        self.jobs[job.id] = job

        def work():
            try:
                job.result = fn(job)
                job.state = "done"
            except Exception as e:   # surfaced to the page as a toast
                traceback.print_exc()
                job.error, job.state = f"{type(e).__name__}: {e}", "error"
        threading.Thread(target=work, daemon=True).start()
        return job


def _mk_handler(S: State):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def _send(self, code, body: bytes, ctype="application/json; charset=utf-8"):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _json(self, obj, code=200):
            self._send(code, to_json(obj))

        def _authed(self):
            return self.headers.get("X-BEOL-Key") == S.token

        def _body(self):
            n = int(self.headers.get("Content-Length") or 0)
            return json.loads(self.rfile.read(n) or b"{}") if n else {}

        def do_GET(self):
            u = urllib.parse.urlparse(self.path)
            if u.path in ("/", "/index.html"):
                page = S.html.replace(b"</head>", ('<script>window.__BEOL_KEY__="%s";</script></head>' % S.token).encode("ascii"), 1)
                return self._send(200, page, "text/html; charset=utf-8")
            if u.path == "/api/ping":
                S.last_ping = time.time()
                return self._json({"ok": True, "version": __version__, "native": S.native})
            if u.path == "/api/file":
                if not self._authed():
                    return self._json({"error": "unauthorized"}, 401)
                path = urllib.parse.parse_qs(u.query).get("path", [""])[0]
                if path not in S.allowed or not os.path.isfile(path):
                    return self._json({"error": "not allowed"}, 403)
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(os.path.getsize(path)))
                self.end_headers()
                with open(path, "rb") as f:
                    while chunk := f.read(1 << 20):
                        self.wfile.write(chunk)
                return
            if u.path == "/api/job":
                if not self._authed():
                    return self._json({"error": "unauthorized"}, 401)
                j = S.jobs.get(urllib.parse.parse_qs(u.query).get("id", [""])[0])
                if not j:
                    return self._json({"error": "no such job"}, 404)
                if j.state == "run":
                    return self._json({"state": "run", "stage": j.stage, "pct": j.pct})
                if j.body is None:
                    try:
                        j.body = to_json({"state": "done", "result": j.result} if j.state == "done" else {"state": "error", "error": j.error})
                    except Exception as e:     # the result could not be encoded: say so instead of dropping the connection
                        traceback.print_exc()
                        j.body = to_json({"state": "error", "error": f"結果無法傳送到介面（{type(e).__name__}: {e}）"})
                    j.result = None
                return self._send(200, j.body)
            self._send(404, b"not found", "text/plain")

        def do_POST(self):
            u = urllib.parse.urlparse(self.path)
            if not self._authed():
                return self._json({"error": "unauthorized"}, 401)
            try:
                if u.path == "/api/upload":      # browser mode: stream the file to a temp folder
                    name = os.path.basename(urllib.parse.parse_qs(u.query).get("name", ["upload.dat"])[0]) or "upload.dat"
                    dst = os.path.join(S.tmp, f"{uuid.uuid4().hex[:6]}_{name}")
                    left = int(self.headers.get("Content-Length") or 0)
                    with open(dst, "wb") as f:
                        while left > 0:
                            chunk = self.rfile.read(min(1 << 20, left))
                            if not chunk:
                                break
                            f.write(chunk)
                            left -= len(chunk)
                    S.allowed.add(dst)
                    return self._json({"path": dst, "name": name, "size": os.path.getsize(dst)})
                if u.path == "/api/save":        # exports (PPT / HTML / xlsx / json): written next to the exe instead of going through a browser download
                    name = os.path.basename(urllib.parse.parse_qs(u.query).get("name", ["export.dat"])[0]) or "export.dat"
                    name = "".join("_" if ch in '\\/:*?"<>|' else ch for ch in name)
                    left = int(self.headers.get("Content-Length") or 0)
                    last = None
                    for folder in S.out_dirs:
                        try:
                            os.makedirs(folder, exist_ok=True)
                            stem, ext = os.path.splitext(name)
                            dst, k = os.path.join(folder, name), 1
                            while os.path.exists(dst):
                                k += 1
                                dst = os.path.join(folder, f"{stem} ({k}){ext}")
                            with open(dst, "wb") as f:
                                while left > 0:
                                    chunk = self.rfile.read(min(1 << 20, left))
                                    if not chunk:
                                        break
                                    f.write(chunk)
                                    left -= len(chunk)
                            return self._json({"path": dst, "folder": folder, "name": os.path.basename(dst)})
                        except OSError as e:     # folder not writable (read-only share, Program Files…) → next candidate
                            last = e
                            if left != int(self.headers.get("Content-Length") or 0):
                                break            # body already consumed: cannot retry elsewhere
                    return self._json({"error": f"無法寫入檔案：{last}"}, 500)
                d = self._body()
                if u.path == "/api/reveal":      # open the folder of an exported file
                    p = d.get("path", "")
                    if os.path.isfile(p) and os.path.dirname(p) in S.out_dirs:
                        try:
                            if os.name == "nt":
                                import subprocess
                                subprocess.Popen(["explorer", "/select,", os.path.normpath(p)])
                            else:
                                import subprocess
                                subprocess.Popen(["xdg-open", os.path.dirname(p)])
                        except Exception:
                            pass
                    return self._json({"ok": True})
                if u.path == "/api/pick":
                    r = S.picker() if S.picker else None
                    if r:
                        S.allowed.add(r["path"])
                    return self._json(r)
                if u.path == "/api/open":
                    path, sheet = d["path"], d.get("sheet")
                    if path not in S.allowed:
                        return self._json({"error": "not allowed"}, 403)
                    if not os.path.isfile(path):
                        return self._json({"error": f"找不到檔案：{path}"}, 400)

                    def f(job):
                        job.stage = "parse"
                        prog = lambda p: setattr(job, "pct", p)
                        cols = d.get("cols")
                        if cols is None and (d.get("pick") or data.needs_pick(path, sheet)):
                            # very large sheet: list its columns first, the user chooses what to load
                            info = data.scan_columns(path, sheet, progress=prog)
                            if info["hasRefs"]:
                                return {"pick": info, "size": os.path.getsize(path)}
                        S.raw = None
                        raw = data.load_selected(path, sheet, cols, int(d["headerRow"]), progress=prog) if cols is not None else data.load_raw(path, sheet)
                        S.raw = raw
                        return {"sheets": raw.sheets, "sheet": raw.sheet, "head": data.head_aoa(raw), "nRowsRaw": raw.nrows, "nCols": raw.ncols,
                                "size": os.path.getsize(path)}
                    return self._json({"job": S.run_job(f).id})
                if u.path == "/api/stats":
                    if S.raw is None:
                        return self._json({"error": "尚未載入檔案"}, 400)
                    return self._json(data.column_stats(S.raw))
                if u.path == "/api/build":
                    if S.raw is None:
                        return self._json({"error": "尚未載入檔案"}, 400)
                    return self._json({"job": S.run_job(lambda job: (setattr(job, "stage", "table"), B.build(S.raw, d))[1]).id})
                if u.path == "/api/quit":
                    threading.Thread(target=lambda: (time.sleep(0.2), os._exit(0)), daemon=True).start()
                    return self._json({"ok": True})
            except Exception as e:
                traceback.print_exc()
                return self._json({"error": f"{type(e).__name__}: {e}"}, 500)
            self._json({"error": "not found"}, 404)
    return H


def start(html: bytes, picker=None, port: int = 0):
    S = State(html, picker)
    srv = ThreadingHTTPServer(("127.0.0.1", port), _mk_handler(S))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return S, srv, srv.server_address[1]
