# BEOL 分析戰報 桌面版

同一份介面（`BEOL_Report.html`），資料改由 Python 讀取與彙整，不受瀏覽器記憶體限制。

## 最簡單的用法：一個檔案

```
python make_BEOL_Desktop.py          # 在 BEOL_Analysis 根目錄；寫出原始碼 → 安裝缺少的套件 → 打包 BEOL_Analysis.exe → 啟動
python make_BEOL_Desktop.py --force  # 重新打包；--onedir 資料夾版；--no-run 只打包
```

`make_BEOL_Desktop.py` 由 `python tools/pack_desktop.py` 產生（改過 desktop/ 或 src/ 之後要重跑）。打包好的 exe 內含 Python 與所有套件，別台電腦不必安裝任何東西。

## 執行（開發時，不打包）

```
cd desktop
pip install -r requirements.txt
python build_desktop.py --html     # 把最新介面複製進 beol_desktop/web/
python run_desktop.py              # 開啟視窗；加 --browser 改用預設瀏覽器
```

## 打包成 exe（Windows）

```
python build_desktop.py            # dist\BEOL_Analysis\BEOL_Analysis.exe（資料夾版，建議）
python build_desktop.py --onefile  # dist\BEOL_Analysis.exe（單檔，啟動較慢）
```

把 `dist\BEOL_Analysis` 整個資料夾交給使用者，雙擊裡面的 `BEOL_Analysis.exe`。對方不需要安裝 Python。
視窗使用 Windows 內建的 Edge WebView2；沒有的電腦會自動改用預設瀏覽器。訊息記錄在 `%TEMP%\BEOL_Analysis.log`。

## 行為

- 小於 8 MB 的檔案：與 HTML 版完全相同的處理路徑。
- 8 MB 以上：Python 讀檔（xlsx／xlsm／xls／xlsb／csv／tsv／txt），長表轉寬表、每片取平均、片內 σ 都在 Python 完成，介面只收到每片一列的資料表。
- 資料只在本機處理：服務只聽 127.0.0.1，且只讀取你選過的檔案。

## 超寬的表（幾千欄）

xlsx 工作表超過 1,500 萬格（列 × 欄）且超過 200 欄時，會先掃描欄位並跳出「選擇要載入的欄位」：預設勾選 Wafer／Lot、數值與時間欄，比較欄（condition）請用搜尋找出來勾選。只有勾選的欄會被讀進來，之後可在設定頁按「重新選擇欄位」。選擇會依檔名記住。

## 目前的限制（大檔路徑）

- 「by Site value」粒度與徑向分布圖不可用（介面只拿到 wafer 層級）。
- 「連結資料」的第二個檔案仍由瀏覽器讀取，適合小檔（機台履歷等）。
- 100 萬列 × 30 欄的 xlsx 約需 2.4 GB 記憶體、30 多秒。

## 大小

只依賴 numpy、python-calamine、pywebview（不使用 polars／pandas，兩者會讓 exe 超過 100 MB）。單檔 exe 約 30 MB。

## 測試

```
python tests/parity.py                 # JS 路徑 vs Python 路徑逐格比對（需要 playwright）
python tests/bigfile.py <檔案> --pick   # 大檔端到端
```
