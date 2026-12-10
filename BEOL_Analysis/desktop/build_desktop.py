#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BEOL 分析戰報 桌面版：打包成 exe（在 Windows 上執行）

    pip install -r requirements.txt
    python build_desktop.py            # 資料夾版 dist/BEOL_Analysis/BEOL_Analysis.exe（啟動快，建議）
    python build_desktop.py --onefile  # 單一 exe（每次啟動要先解壓縮，較慢）
    python build_desktop.py --html     # 只更新介面（不打包），之後可用 python run_desktop.py 直接執行
"""
import pathlib, shutil, subprocess, sys

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
WEB = HERE / "beol_desktop" / "web"


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    # 1) the UI is the same single-file HTML as the browser tool
    subprocess.run([sys.executable, str(ROOT / "build.py")], check=True, cwd=ROOT)
    html = ROOT / "BEOL_Report.html"
    if not html.exists():
        sys.exit("找不到 BEOL_Report.html（vendor/ 缺檔？桌面版需要離線完整版）")
    WEB.mkdir(parents=True, exist_ok=True)
    shutil.copy2(html, WEB / "BEOL_Report.html")
    print(f"介面已更新：{WEB / 'BEOL_Report.html'}")
    if "--html" in sys.argv:
        return
    # 2) PyInstaller
    sep = ";" if sys.platform.startswith("win") else ":"
    cmd = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--name", "BEOL_Analysis", "--windowed",
           "--onefile" if "--onefile" in sys.argv else "--onedir",
           "--add-data", f"{WEB / 'BEOL_Report.html'}{sep}beol_desktop/web",
           "--hidden-import", "fastexcel", "--collect-binaries", "polars", "--collect-binaries", "fastexcel",
           "--exclude-module", "matplotlib", "--exclude-module", "pandas", "--exclude-module", "tkinter",
           str(HERE / "run_desktop.py")]
    subprocess.run(cmd, check=True, cwd=HERE)
    out = HERE / "dist" / ("BEOL_Analysis.exe" if "--onefile" in sys.argv else "BEOL_Analysis")
    print(f"完成：{out}")


if __name__ == "__main__":
    main()
