# 驗收：修改照片拍攝日期與 DPI

日期：2026-12-26

## 範圍

- 新增「修改照片拍攝日期」：自己填（每張可以不同）、整批提前或延後、用檔名裡的日期，或用檔案的修改日期。
- 新增「修改圖片 DPI」：300、600、150、96、72 或自訂，同時列出印出來的大小。
- 「看照片的拍攝資訊」多列一項檔案裡寫的 DPI。
- 支援 JPEG、PNG、WebP、TIFF；HEIC 與 AVIF 原本就有欄位時才能改。一次 500 張，單檔 100 MB。

## 檢查

測試圖片由程式產生，沒有真實照片。

| 測試 | 結果 |
| --- | --- |
| 改日期前後，用 ImageMagick 解開 JPEG、PNG、WebP、TIFF、AVIF 比較每個畫素 | 完全相同 |
| 改 DPI 前後，用 ImageMagick 解開 JPEG、PNG、WebP、TIFF 比較每個畫素 | 完全相同 |
| 用另外寫的 Python 程式讀出 PNG、WebP、TIFF、HEIC、AVIF 的日期與 DPI，並檢查 PNG 的 CRC 與 WebP 的長度 | 都正確 |
| 用 ImageMagick 讀出 JPEG 與 TIFF 的日期與 DPI | 都正確 |
| HEIC 與 AVIF 改日期 | 檔案大小不變，只有 7 個位元組不同，就是日期的數字；這裡的工具解不開測試用的 HEIC，所以沒有比較畫素 |
| 在檔案的每個位置截斷，或改掉一個位元組（Rust 測試） | 沒有當掉 |
| Chromium、Firefox、WebKitGTK 處理同一批 7 張照片 | 改日期的 7 個檔案與改 DPI 的 5 個檔案逐位元組相同，沒有程式錯誤 |

Chromium 在 1280 px 與 375 px（深色）沒有橫向捲動，沒有對外連線。

## 已知限制

- 有些相簿不讀 PNG 與 WebP 裡的日期，畫面上會建議先轉成 JPEG。
- 照片裡的 GPS 時間是另外的欄位，不會跟著改。
- 部分手機把好幾張照片放在同一個 JPEG 裡，那份清單記錄的長度不會更新。
- 還沒有上傳到 Google 相簿、iCloud 照片確認排序，也還沒用 Windows 檔案總管、Photoshop 與實體手機打開確認。
