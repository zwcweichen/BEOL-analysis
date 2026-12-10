"""Entry point: local server + a native window (pywebview / WebView2). Falls back to the default browser."""
from __future__ import annotations

import os
import sys
import threading
import time
import webbrowser

from . import server

TITLE = "BEOL 分析戰報"
FILE_TYPES = ("Excel CSV (*.xlsx;*.xlsm;*.xls;*.xlsb;*.csv;*.tsv;*.txt)", "All files (*.*)")   # pywebview: description may only hold letters, digits and spaces


def _close_splash(*_):
    """the exe shows a start-up picture while it unpacks (PyInstaller splash); remove it once the window is up"""
    try:
        import pyi_splash   # only exists inside a build made with --splash
        pyi_splash.close()
    except Exception:
        pass


def _html() -> bytes:
    base = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
    for p in (os.path.join(base, "web", "BEOL_Report.html"), os.path.join(os.path.dirname(os.path.abspath(__file__)), "web", "BEOL_Report.html")):
        if os.path.isfile(p):
            with open(p, "rb") as f:
                return f.read()
    raise SystemExit("找不到 web/BEOL_Report.html，請先執行 build_desktop.py")


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if sys.stdout is None or sys.stderr is None:   # windowed exe has no console: keep messages in a log file instead of crashing on print
        import tempfile
        log = open(os.path.join(tempfile.gettempdir(), "BEOL_Analysis.log"), "a", encoding="utf-8", buffering=1)
        sys.stdout = sys.stdout or log
        sys.stderr = sys.stderr or log
    use_browser = "--browser" in argv
    window = {"w": None}

    def pick():
        w = window["w"]
        if w is None:
            return None
        import webview
        kind = getattr(getattr(webview, "FileDialog", None), "OPEN", None) or getattr(webview, "OPEN_DIALOG", 10)   # name changed across pywebview versions
        try:
            r = w.create_file_dialog(kind, allow_multiple=False, file_types=FILE_TYPES)
        except ValueError:   # a pywebview version with a stricter filter syntax: open the dialog without a filter rather than fail
            r = w.create_file_dialog(kind, allow_multiple=False)
        if not r:
            return None
        p = r[0] if isinstance(r, (list, tuple)) else r
        return {"path": p, "name": os.path.basename(p), "size": os.path.getsize(p)}

    S, srv, port = server.start(_html(), picker=pick)
    url = f"http://127.0.0.1:{port}/"
    if "--no-ui" in argv:           # tests: serve only
        _close_splash()
        print(f"serving {url}  key={S.token}", flush=True)
        while True:
            time.sleep(3600)
    if not use_browser:
        try:
            import webview
            S.native = True
            window["w"] = webview.create_window(TITLE, url, width=1560, height=980, min_size=(1100, 700), text_select=True)
            try:
                window["w"].events.shown += _close_splash     # keep the start-up picture until the window is really there
            except Exception:
                _close_splash()
            webview.start()          # blocks until the window closes
            return 0
        except Exception as e:       # no WebView2 / no GUI toolkit → default browser
            S.native, window["w"] = False, None
            print(f"native window unavailable ({e}); opening the default browser", file=sys.stderr)
    _close_splash()
    webbrowser.open(url)
    print(f"{TITLE} 正在 {url} 執行；關閉瀏覽器分頁後約一分鐘會自動結束（或按 Ctrl+C）。")
    try:
        while time.time() - S.last_ping < 90:
            time.sleep(2)
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
