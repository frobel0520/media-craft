# media-craft Progress

更新：2026-12-11（Asia/Taipei）。專案級別：**公開級**（100% 純靜態 Cloudflare Pages + Rust WebAssembly，零後端、零資料庫、零月費）。

## 現況

- 圖片修整功能分支加入液化、仿製與物件清除。以合成圖通過 375 px 觸控模擬、1280 px 滑鼠與 29 項前端測試。正式站與手機實機待驗。[設計與驗收](docs/03-system-design.md#圖片修整)
- PDF 合併與頁面擷取已在功能分支完成，可調整來源順序、設定頁碼並下載。以合成檔通過本機 1280px／375px Chromium、22 項前端測試與建置。正式站待合併後驗收。[設計與限制](docs/03-system-design.md#pdf-工具)
- 圖片轉 PDF 接續 PDF 工作台分支，可調整 JPEG／PNG 順序並匯出 A4 或原圖尺寸。沿用 PDF Worker，正式站與手機實機待驗。[設計與限制](docs/03-system-design.md#圖片轉-pdf)
- 圖片浮水印在功能分支完成：批次替 JPEG／PNG／WebP 加文字浮水印（九宮格或斜向平鋪，可調顏色、字級、不透明度），單張或 ZIP 下載。本機 35 項前端測試（與圖片修整合併後）、建置與 1280px／375px Chromium 通過；正式站與手機實機待驗。[設計與限制](docs/03-system-design.md#圖片浮水印)

- **線上正式站**：https://media-craft.pages.dev（100% 純靜態 Cloudflare Pages，無 Pages Functions middleware，享免費無上限靜態請求與頻寬；由 Harbor 監控在線健康燈號、CI 狀態與開發進度）。
- **核心引擎（Rust + WebAssembly）**：
  - `crates/media-core`（`#![forbid(unsafe_code)]`，零外部相依，`cargo test` **11/11**、`cargo clippy -- -D warnings` **0 警告**）：
    - 8 種圖片格式偵測與標頭尺寸解析（JPEG / PNG / WebP / AVIF / GIF / BMP / SVG / ICO）。
    - TIFF/EXIF/GPS 隱私掃描與 JPEG/PNG/WebP 無損二進位去 EXIF。
    - 純 Rust 編碼器：24-bit Windows BMP、PNG-in-ICO（`≤ 256px`）、16-bit PCM WAV、IEEE 802.3 CRC-32 ZIP。
    - SVG 安全清理與最佳化（`svg.rs`），已透過 [PR #13](https://github.com/frobel0520/media-craft/pull/13) 合併並部署。
  - `crates/media-wasm`：極輕量 `wasm32-unknown-unknown` 執行檔，透過專屬 Web Worker 執行。
- **Web 工作台與視覺系統（`web/`）**：
  - **GCP × iOS 視覺設計系統**（見 [`docs/04-ui-design-system.md`](docs/04-ui-design-system.md)）：`系統 / 淺色 / 深色` 三段式主題切換（預設跟隨系統）、多彩科技光圈（Prismatic Tech Aperture）Brand Icon 與全套書籤／主畫面縮圖（`favicon.svg`、`apple-touch-icon.png`、`icon-512.png`、`site.webmanifest`）。
  - **Canva × Photoshop 工作台骨架**：單層 `56px` 毛玻璃上方欄＋可收合左側導覽欄（桌面展開 `232px` / 窄軌 `72px`、行動版滑出抽屜）。
  - **圖片工作台**：支援 **8 種輸入**（JPEG/PNG/WebP/AVIF/GIF/BMP/SVG/ICO）與 **6 種輸出**（WebP/JPEG/PNG/AVIF/BMP/ICO）、品質滑桿、最大寬度縮放、純無損去 EXIF、Before/After 拉桿對比、批次 ZIP 下載。
  - **影片轉檔工作台（方案 A）**：支援 **4 種輸入**（MP4/WebM/MOV/OGV），提供 WebM/MP4 本地轉檔（解析度上限、位元率、進度條與中止鈕）、Rust WASM 抽離無損 WAV 音訊（含試聽下載）與時間軸高畫質封面擷取（WebP/PNG/JPEG）。
- **效能與安全驗收通過**：
  - 本機 Headless Chrome 實測通過（見 [`docs/evidence/perf-20261120.md`](docs/evidence/perf-20261120.md)）。
  - 正式網址（`https://media-craft.pages.dev`）HTTP 安全標頭（`_headers` 全數生效）與 7 次清快取線上 Web Vitals 驗收通過（LCP `p50=336ms / p95=460ms`、CLS `0.0004`、TBT `p50=0ms / max=2ms`、WASM `7/7` 就緒、第三方請求與 CSP 違規皆為 `0`，見 [`docs/evidence/live-audit-20261120.md`](docs/evidence/live-audit-20261120.md)）。

## 待辦

- [x] 【中】正式網址（`https://media-craft.pages.dev`）實測效能與安全標頭核對（已完成，見 [`docs/evidence/live-audit-20261120.md`](docs/evidence/live-audit-20261120.md)）。
- [x] 【中】UI 視覺定調與工作台骨架（GCP × iOS 設計系統、系統預設主題、多彩科技光圈 Icon、Canva × Photoshop 單層頂欄與可收合側邊欄）。
- [x] 【中】圖片轉檔格式擴充（8 輸入 × 6 輸出）與影片轉檔工作台方案 A（MP4/WebM/MOV/OGV → WebM/MP4/WAV/封面圖）。
- [x] 【中】圖片工作台進階編輯（智慧置中裁切比例、90° 旋轉與水平／垂直翻轉、自訂輸出檔名規則、批次進度條與中止鈕）。
- [x] 【中】圖片批次保留原檔名與失敗後重試已合併（[PR #23](https://github.com/frobel0520/media-craft/pull/23)，合併提交 `d201b75`，[CI 與部署](https://github.com/frobel0520/media-craft/actions/runs/45381455434) 成功），見[圖片批次回復驗收](docs/evidence/image-batch-recovery-20261124.md)；正式站 Chromium 已複驗，實體手機待驗。
- [x] 【低】Favicon／PWA 圖示組產生器（已合併，見 [圖示驗收](docs/evidence/favicon-pwa-20261123.md)）。
- [x] 【低】SVG 清理工作台：[正式部署](https://github.com/frobel0520/media-craft/actions/runs/45103253934) 成功，Rust 單元測試與 Clippy 由 CI 通過。2026-11-24 正式站 Chromium（375px、1280px）確認可預覽與下載，輸出可重新解析、保留 viewBox、移除中繼資料及外部引用；預覽 0 外部請求、0 CSP 違規，兩種寬度均無橫向溢出。另見[2026-11-23 正式站驗證](docs/evidence/svg-production-20261123.md)，涵蓋腳本與事件屬性清理及單一小檔耗時。WASM 由約 74 KB 增為約 94 KB。
- [x] 【低】站內 0 成本 SEO 與 AI 搜尋優化（已合併，見 [SEO 驗收](docs/evidence/static-seo-20261123.md)）。
- [x] 【低】前端補齊自動化單元／元件測試（Vitest）並納入 CI（已合併，見 [Vitest 驗收](docs/evidence/web-vitest-ci-20261123.md)）。
- [x] 【低】GIF 最佳化已合併（[PR #18](https://github.com/frobel0520/media-craft/pull/18)，合併提交 `52481fa`，[CI 與部署](https://github.com/frobel0520/media-craft/actions/runs/45520788706) 成功），影格、透明與播放時間驗證見 [GIF 驗收](docs/evidence/gif-optimize-20261123.md)；正式站 Chromium 已複驗透明、影格與時序，實體手機待驗。
- [x] 【低】音訊區間試聽與 WAV 匯出已合併（[PR #19](https://github.com/frobel0520/media-craft/pull/19)，合併提交 `b180dfb`，[CI 與部署](https://github.com/frobel0520/media-craft/actions/runs/45326891372) 成功），見[音訊剪輯驗收](docs/evidence/audio-clip-20261123.md)；正式站 Chromium 已複驗試聽、WAV 與 27.47 MiB 大檔，實體手機待驗。

## 暫緩

- HEIC 本機解碼：Owner 2026-11-28 決定先不做。Chromium 原生解碼不可行；可行做法是按需載入 `libheif-js` WASM 版，但需先決定 LGPL-3.0 義務與 HEVC 專利立場。評估與候選比較見 [HEIC 可行性評估](docs/evidence/heic-feasibility-20261126.md)，恢復時從該文件的「是否達到實作前提」開始。

## 限制

- 尚未完成實體手機（iOS Safari / Android Chrome）大圖／影片批次處理實測。
- 影片轉檔方案 A 仰賴瀏覽器原生 `MediaRecorder` 與 `AudioContext` 解碼，尚不支援 MKV / AVI 等冷門容器。
- `crates/media-core` 維持零外部相依；若未來模組（如 HEIC 或 FFmpeg.wasm）需引入外部相依，須先於 `docs/03-system-design.md` 記錄體積、授權與安全評估。已用合成 HEIC 確認目前 Chromium 的原生 Worker 解碼不支援該樣本，候選解碼器尚待選型。[可行性證據](docs/evidence/heic-feasibility-20261126.md)
