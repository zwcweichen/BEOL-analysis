#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v3.18 模擬資料：EDA／JMP 匯出的長表（一列一個量測點）
欄位與實際匯出相同：Wafer ID, FAB Name, Part ID, Step ID, Lot ID, Item Name, Item Value by Site, Site ID
- 同一個 Item Name（IM_THK_CU…）在兩個 Step 各量一次 → 必須視為兩個 item
- IM_THK_CU 每片 15 點；THK_CU_S16～S19、NOVA_THK 每片只有 site 1
- 埋入的現象：
  (1) 07820.050 的 IM_THK_CU：FAB18 整片偏高約 +1.6σ（by wafer、by site 都看得到）
  (2) 08461.040 的 IM_THK_CU：FAB18 只有外圈 site 11～15 偏低（片平均只偏一點，by site 的片內 σ 與分布才看得出來）

    python sample_data/gen_site_long.py            # sample_data/variants/S_site_long.xlsx（600 片，約 2.4 萬列）
    python sample_data/gen_site_long.py --big      # sample_data/variants/S_site_long_1M.csv（約 107 萬列，測試桌面版 Python 路徑）
"""
import csv, pathlib, random, sys

OUT = pathlib.Path(__file__).resolve().parent / "variants"
STEPS = [("07820.050 TMCUCMP_5", "1U", 8400.0), ("08461.040 TM3CUCMP_5", "0X", 8120.0)]
HDR = ["Wafer ID", "FAB Name", "Part ID", "Step ID", "Lot ID", "Item Name", "Item Value by Site", "Site ID"]
SITE_ORDER = [11, 10, 15, 14, 13, 12, 1, 2, 3, 4, 5, 6, 7, 9, 8]   # 匯出的列順序不是 1～15


def rows(n_wafer, seed=18):
    rnd = random.Random(seed)
    for w in range(n_wafer):
        lot = f"UK{chr(65 + (w // 25) // 26 % 26)}{(w // 25) % 1000:03d}"
        wafer = f"{lot}.{w % 25 + 1:02d}"
        cip = (w // 25) % 6 == 5          # 每 6 個 lot 有 1 個 FAB18
        fab = "FAB18" if cip else "FAB15"
        for si, (step, suf, base) in enumerate(STEPS):
            lot_id = f"{lot}.00-{suf}"
            wmean = base + rnd.gauss(0, 45) + (72 if cip and si == 0 else 0)      # (1) 整片偏移，約 +1.6 × 45
            for s in SITE_ORDER:
                edge = -110 if (cip and si == 1 and s >= 11) else 0               # (2) 只有外圈
                yield [wafer, fab, "TMTX27E0001A", step, lot_id, "IM_THK_CU", round(wmean + rnd.gauss(0, 38) + edge, 3), s]
            for k, nm in enumerate(["THK_CU_S19", "THK_CU_S18"]):
                yield [wafer, fab, "TMTX27E0001A", step, lot_id, nm, round(wmean + 150 - 80 * k + rnd.gauss(0, 50), 3), 1]
            yield [wafer, fab, "TMTX27E0001A", step, lot_id, "THK_CU_S17", round(215 + rnd.gauss(0, 6), 3), 1]
            yield [wafer, fab, "TMTX27E0001A", step, lot_id, "THK_CU_S16", round(88 + rnd.gauss(0, 3), 3), 1]
            yield [wafer, fab, "TMTX27E0001A", step, lot_id, "NOVA_THK", round(wmean + rnd.gauss(0, 20), 3), 1]


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    if "--big" in sys.argv:
        p = OUT / "S_site_long_1M.csv"
        with open(p, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(HDR)
            n = 0
            for r in rows(26700):
                w.writerow(r)
                n += 1
        print(f"{p.name}: {n:,} rows")
        return
    import xlsxwriter
    p = OUT / "S_site_long.xlsx"
    wb = xlsxwriter.Workbook(str(p), {"constant_memory": True})
    ws = wb.add_worksheet("TBCS_query")
    ws.write_row(0, 0, HDR)
    n = 0
    for r in rows(600):
        n += 1
        ws.write_row(n, 0, r)
    wb.close()
    print(f"{p.name}: {n:,} rows")


if __name__ == "__main__":
    main()
