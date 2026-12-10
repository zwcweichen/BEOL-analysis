#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Pack the desktop edition into ONE self-contained script: make_BEOL_Desktop.py

    python tools/pack_desktop.py        # run after build.py (needs BEOL_Report.html) → writes make_BEOL_Desktop.py

The generated script, run on any Windows PC with Python: writes the sources, installs missing packages,
builds BEOL_Analysis.exe with PyInstaller and starts it.
"""
import base64, hashlib, lzma, pathlib, subprocess, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
FILES = {   # path inside the build folder : source path in the repo
    "run_desktop.py": "desktop/run_desktop.py",
    "requirements.txt": "desktop/requirements.txt",
    "beol_desktop/__init__.py": "desktop/beol_desktop/__init__.py",
    "beol_desktop/data.py": "desktop/beol_desktop/data.py",
    "beol_desktop/xlsx_stream.py": "desktop/beol_desktop/xlsx_stream.py",
    "beol_desktop/build.py": "desktop/beol_desktop/build.py",
    "beol_desktop/server.py": "desktop/beol_desktop/server.py",
    "beol_desktop/app.py": "desktop/beol_desktop/app.py",
    "beol_desktop/web/BEOL_Report.html": "BEOL_Report.html",
    "splash.png": "desktop/splash.png",
}

TEMPLATE = r'''#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""BEOL 分析戰報 桌面版 __VERSION__ — 一個檔案完成：寫出原始碼 → 安裝缺少的套件 → 打包成 exe → 啟動

    python make_BEOL_Desktop.py             # 產生 BEOL_Analysis.exe（單一檔案）並啟動；已經有 exe 就直接啟動
    python make_BEOL_Desktop.py --force     # 重新打包
    python make_BEOL_Desktop.py --onedir    # 改成資料夾版 BEOL_Analysis\BEOL_Analysis.exe（啟動較快）
    python make_BEOL_Desktop.py --no-run    # 只打包，不啟動
    python make_BEOL_Desktop.py --no-splash # 不要啟動畫面

打包好的 exe 內含 Python 與所有套件，拿到別台電腦不需要安裝任何東西。
"""
import base64, hashlib, importlib.util, lzma, os, pathlib, shutil, subprocess, sys, tempfile

HERE = pathlib.Path(__file__).resolve().parent
SRC = HERE / "BEOL_Desktop_src"
NEED = {"numpy": "numpy>=1.26", "python_calamine": "python-calamine>=0.2", "webview": "pywebview>=5.0", "PyInstaller": "pyinstaller>=6.6"}
FILES = {
__FILES__}


def say(msg):
    print(msg, flush=True)


def extract():
    for rel, (sha, blob) in FILES.items():
        data = lzma.decompress(base64.b64decode(blob))
        if hashlib.sha256(data).hexdigest() != sha:
            sys.exit(f"檔案損毀：{rel}（請重新取得 make_BEOL_Desktop.py）")
        dst = SRC / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(data)
    say(f"[1/3] 已寫出 {len(FILES)} 個原始檔到 {SRC.name}\\")


def ensure_packages():
    missing = [spec for mod, spec in NEED.items() if importlib.util.find_spec(mod) is None]
    if not missing:
        say("[2/3] 需要的套件都已安裝")
        return
    say("[2/3] 安裝缺少的套件：" + "、".join(missing))
    # 用「這個 python 自己的 pip」安裝，避免裝到另一個 Python
    r = subprocess.run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check", *missing])
    if r.returncode != 0:
        sys.exit("套件安裝失敗。若公司網路需要 proxy 或內部 PyPI，請先設定 pip 後再執行一次。")
    importlib.invalidate_caches()


def build(onedir):
    say("[3/3] PyInstaller 打包中（第一次約 1～3 分鐘）…")
    work = pathlib.Path(tempfile.mkdtemp(prefix="beol_build_"))
    sep = ";" if os.name == "nt" else ":"
    cmd = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--log-level", "WARN", "--name", "BEOL_Analysis", "--windowed",
           "--onedir" if onedir else "--onefile",
           "--distpath", str(HERE), "--workpath", str(work / "work"), "--specpath", str(work),
           "--add-data", f"{SRC / 'beol_desktop' / 'web' / 'BEOL_Report.html'}{sep}beol_desktop/web",
           "--hidden-import", "python_calamine",
           "--exclude-module", "matplotlib", "--exclude-module", "pandas", "--exclude-module", "tkinter", "--exclude-module", "polars", "--exclude-module", "pyarrow", "--exclude-module", "scipy", "--exclude-module", "cryptography", "--exclude-module", "pydantic", "--exclude-module", "pydantic_core", "--exclude-module", "yaml", "--exclude-module", "setuptools", "--exclude-module", "pkg_resources", "--exclude-module", "IPython", "--exclude-module", "pytest", "--exclude-module", "PIL", "--exclude-module", "numpy.f2py", "--exclude-module", "numpy.distutils", "--exclude-module", "numpy.testing", "--exclude-module", "unittest", "--exclude-module", "pydoc", "--exclude-module", "doctest", "--exclude-module", "lib2to3",
           "--paths", str(SRC), str(SRC / "run_desktop.py")]
    # start-up picture shown by the exe while it unpacks (needs Tcl/Tk in this Python; skipped automatically when missing or when it fails)
    splash = ["--splash", str(SRC / "splash.png")] if os.name == "nt" and importlib.util.find_spec("_tkinter") is not None and "--no-splash" not in sys.argv else []
    r = subprocess.run(cmd[:-1] + splash + cmd[-1:], cwd=SRC)
    if r.returncode != 0 and splash:
        say("含啟動畫面的打包失敗，改為不含啟動畫面再試一次…")
        r = subprocess.run(cmd, cwd=SRC)
    shutil.rmtree(work, ignore_errors=True)
    if r.returncode != 0:
        sys.exit("打包失敗，請把上面的訊息提供給開發者。")


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    args = set(sys.argv[1:])
    onedir = "--onedir" in args
    ext = ".exe" if os.name == "nt" else ""
    exe = (HERE / "BEOL_Analysis" / f"BEOL_Analysis{ext}") if onedir else (HERE / f"BEOL_Analysis{ext}")
    stamp = HERE / "BEOL_Desktop_src" / ".built"
    tag = "__VERSION__|" + ("onedir" if onedir else "onefile")
    fresh = exe.exists() and stamp.exists() and stamp.read_text(encoding="utf-8") == tag
    if "--force" in args or not fresh:
        extract()
        ensure_packages()
        build(onedir)
        if not exe.exists():
            sys.exit(f"找不到打包結果：{exe}")
        stamp.write_text(tag, encoding="utf-8")
        say(f"完成：{exe}（{exe.stat().st_size / 1e6:.0f} MB）" if not onedir else f"完成：{exe}")
    else:
        say(f"已有 {exe.name}（版本相同），直接啟動；要重新打包請加 --force")
    if "--no-run" not in args:
        say("啟動 BEOL 分析戰報…")
        subprocess.Popen([str(exe)], cwd=str(exe.parent))


if __name__ == "__main__":
    main()
'''


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    subprocess.run([sys.executable, str(ROOT / "build.py")], check=True, cwd=ROOT, stdout=subprocess.DEVNULL)
    ns = {}
    exec((ROOT / "desktop/beol_desktop/__init__.py").read_text(encoding="utf-8"), ns)
    lines = []
    for rel, src in FILES.items():
        data = (ROOT / src).read_bytes()
        blob = base64.b64encode(lzma.compress(data, preset=9)).decode("ascii")
        lines.append(f'    "{rel}": ("{hashlib.sha256(data).hexdigest()}", "{blob}"),\n')
    out = ROOT / "make_BEOL_Desktop.py"
    out.write_text(TEMPLATE.replace("__FILES__", "".join(lines)).replace("__VERSION__", "v" + ns["__version__"]), encoding="utf-8")
    print(f"wrote {out.name} ({out.stat().st_size / 1e6:.2f} MB, {len(FILES)} files)")


if __name__ == "__main__":
    main()
