# media-craft

100% 瀏覽器本地執行的 **Rust + WebAssembly 多媒體工作台**（多媒體微服務中心）——支援圖片壓縮、格式轉換（輸出 WebP、JPEG、PNG、AVIF、BMP、ICO）、指定檔案大小或尺寸、隱私雷達（EXIF / GPS / 相機資訊偵測）、無損二進位去 EXIF 與批次打包下載 ZIP；另有圖片修整、圖片浮水印、SVG 清理、Favicon／PWA 圖示、GIF 最佳化、影片轉檔、音訊剪輯與合併，以及 PDF 工具。

所有處理皆在瀏覽器內完成，HTML 的 CSP 限制為 `connect-src 'self'`，**檔案不會上傳**。

**圖片去背**：選擇 JPEG、PNG 或 WebP，按「自動去背」後可手動擦除或還原邊緣，下載透明 PNG。第一次執行時才從本站載入模型與推論引擎。[使用限制與模型來源](docs/03-system-design.md#圖片去背)

## 架構概覽

- **`crates/media-core`**（`#![forbid(unsafe_code)]`，零外部相依）：
  - Magic-byte 格式偵測與標頭尺寸解析（JPEG / PNG / WebP / GIF / BMP）。
  - TIFF/EXIF IFD 解析器（相機廠牌型號、拍攝時間、軟體、GPS 座標偵測）與 PNG/WebP 中繼資料掃描。
  - 無損二進位中繼資料剝離（JPEG / PNG / WebP，0% 重新編碼畫質損失），保留照片方向與色彩描述檔，並丟棄影像結尾後附加的影片。
  - 零相依 ZIP 封裝器（IEEE 802.3 CRC-32）。
  - SVG 安全清理與最佳化（移除腳本、事件屬性、外部引用、DOCTYPE／實體、註解與編輯器資料，保留 viewBox；可另選移除固定寬高、標題說明與減少座標小數位數）。
  - GIF 容器無損最佳化（移除註解延伸區塊、壓縮子區塊框架，影格資料維持原本的 LZW 編碼）。
  - ICO 封裝（由 PNG 產生 `favicon.ico`）與 16-bit PCM WAV 編碼。
  - GIF 重新壓縮（減色、縮小、丟影格、只存變動區域），可指定檔案大小上限。
  - 多張圖片合成 GIF，每張各有 256 色，並以細點混色減少照片的色塊。
- **`crates/media-wasm`**：
  - 編譯為輕量 `wasm32-unknown-unknown`（2026-12-22 release 建置實測 164,654 bytes，約 161 KiB）供瀏覽器直接載入。
- **`web/`**（Vite + React + TypeScript）：
  - Web Worker 非同步執行 Rust WASM + 硬體加速 `OffscreenCanvas` 圖片壓縮與轉檔。
  - 圖片修整工作台支援液化推移、仿製筆刷、手繪遮罩清除小物件，以及本機 PNG 匯出。
  - 圖片打碼可用方框或筆刷遮住臉、車牌與個資，換成色塊或馬賽克；輸出維持原尺寸，不含被遮的內容與 EXIF。
  - 圖片加文字與標註可加文字、箭頭、方框、螢光筆與手繪，每一個都能再移動與修改；輸出維持原尺寸，不含 EXIF。
  - PDF 工作台可排列輸入檔案、指定每份的頁碼，並由專用 Worker 合併為一份 PDF 或從單檔擷取頁面；也可以看著縮圖逐頁旋轉、刪除與排序。
  - PDF 轉圖片可選頁碼與解析度，每頁存成一張 JPEG 或 PNG，多頁打包 ZIP；表單內容與註解會一併畫出。
  - 壓縮 PDF 只縮小裡面的圖片，文字、連結、書籤與表單都保留；三種壓縮程度，可逐頁比較前後畫質。
  - PDF 填寫文字可以在申請書上填文字、日期、打勾、打叉與圈選，不必列印；其他內容不變。
  - PDF 簽名可以手寫或放上簽名圖，照片會自動去掉白紙，拖到頁面上再下載；文字、連結、書籤與表單都保留。
  - PDF 塗黑個資會把頁面換成圖片，姓名、證號等底下的內容真的移除，書籤、附件與文件資訊也一起清掉；可在多頁的同一位置塗黑。
  - PDF 可以加頁碼（選格式與位置，可跳過封面），或加上文字、商標浮水印，標示用途；其他內容不變。
  - 圖片轉 PDF 可排列 JPEG／PNG，每張輸出一頁，使用 A4 直式或依原圖尺寸，全程在相同 Worker 處理。
  - 圖片拼貼與長圖可把最多 30 張圖片由上往下接、左右並排，或排成格子；聊天與網頁截圖重複的部分會自動接合。
  - 圖片浮水印可批次替 JPEG、PNG、WebP 加上文字、圖片或商標浮水印（九個位置或斜向平鋪），輸出移除原始 EXIF 與 GPS。
  - Favicon／PWA 圖示由一張圖片產生整組圖示、`site.webmanifest` 與可貼上的 HTML，並預覽瀏覽器分頁、iPhone 與 Android 的顯示效果，可個別或打包 ZIP 下載。
  - 影片壓縮可輸入檔案大小上限（MB），自動決定畫質與解析度，並檢查輸出沒有超過。
  - 影片可裁切畫面，例如橫式改成 9:16 直式：在預覽上拖曳方框，邊播放邊確認；轉 GIF 與擷取畫面也適用。
  - 影片可加上標題、來源或商標，整部影片或只在一段時間出現，位置與大小直接顯示在預覽上；轉 GIF 與擷取畫面也適用。
  - 影片可上字幕：選取 SRT、VTT 字幕檔，或邊播放邊逐句輸入；可調整樣式與位置，也能把字幕存成 SRT。
  - 影片可加背景音樂或換掉原本的聲音：兩種聲音各自調音量，音樂太短會重複、結尾淡出，輸出前就能試聽；只換配樂時畫質不變。
  - 合併影片可把最多 30 部影片依序接成一部 MP4 或 WebM，尺寸、方向與格式不同也可以；可剪掉每部的頭尾，並選擇留黑邊或裁切。規格相同時直接接合，畫質不變。
  - 圖片合成 GIF 可排列 JPEG、PNG、WebP，設定每張停留時間、尺寸、留邊或裁切、透明背景與重播次數。
  - 合併音訊可把最多 50 段錄音或音樂接成一段 WAV、M4A 或 Opus，格式不同也可以；可試聽、排序，並在每段之間留空白。
  - GIF 可無損精簡，或指定目標大小、寬度、顏色數與影格數來壓縮，保留播放時間、循環及透明度；影片轉檔支援 MP4／WebM 輸出（瀏覽器支援時直接編碼，不必等影片播放完）、抽出 WAV 音訊與時間軸截圖；音訊剪輯可在波形上選取區間，加淡入淡出、調整音量或倒轉，試聽後匯出 WAV、M4A 或 Opus（後兩種依瀏覽器支援）。
  - 開啟過一次後，沒有網路也能使用；圖片去背要先在連線時用過一次，模型才會存在裝置上。
  - 單張圖片可拖曳選擇裁切範圍，提供常用比例與證件照尺寸，並可套用到相同尺寸的其他圖片。
  - 證件照可裁成 1 吋、2 吋、美國簽證或自訂尺寸，需要時換底色，並排滿一張 4 × 6 吋拿去沖印。
  - Before / After 左右拉桿對比、深淺色雙主題、375px 手機與 1280px 桌面響應式版面。

## 本機開發與建置

```bash
# 1. 執行 Rust 單元測試
cargo test --workspace

# 2. 編譯 Rust WASM 核心並複製至前端 public 目錄
rustup target add wasm32-unknown-unknown
cargo build -p media-wasm --target wasm32-unknown-unknown --release
mkdir -p web/public/wasm
cp target/wasm32-unknown-unknown/release/media_wasm.wasm web/public/wasm/media_wasm.wasm

# 3. 啟動前端開發伺服器或建置正式版
cd web
npm ci
npm run dev
# 或 npm run build
```

## 文件

- 專案計畫：[`docs/01-project-plan.md`](docs/01-project-plan.md)
- 系統設計：[`docs/03-system-design.md`](docs/03-system-design.md)
- 介面設計系統：[`docs/04-ui-design-system.md`](docs/04-ui-design-system.md)
- 功能盤點與路線圖：[`docs/05-roadmap.md`](docs/05-roadmap.md)

## 授權與功能參考

- **本專案**：保留所有權利，不是開源專案。原始碼公開供瀏覽，未經同意不得複製、修改或散布，見 [`LICENSE`](LICENSE)。任何人都可以使用網站處理自己的檔案。
- **第三方授權**：正式版用到的 npm 套件、推論引擎與模型，授權全文隨站發布在 [`web/public/licenses/`](web/public/licenses/)，頁尾有連結。新增或升級套件後執行 `npm run licenses` 重新產生，CI 會檢查是否一致。
- **功能參考**：部分功能的方向參考了其他工具，程式碼、介面、圖示與文案都是自行撰寫。參考對象與界線見[系統設計](docs/03-system-design.md#功能參考來源與界線)。
