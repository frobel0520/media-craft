# 03 — System Design（media-craft）

## 1. 整體架構（Zero-Upload Client-Side Pipeline）

```text
[User Browser (Main Thread — React / TypeScript UI)]
   │  File / Blob (ArrayBuffer) — never leaves device
   ▼
[Dedicated Web Worker (src/workers/media.worker.ts)]
   ├── 1. Rust WASM: inspect_image(bytes)
   │      -> Format, Width×Height, EXIF/GPS/XMP/Camera/Software tags
   ├── 2a. Mode = "lossless-strip"
   │      -> Rust WASM: strip_metadata(bytes) (zero pixel re-encoding)
   ├── 2b. Mode = "compress-convert"
   │      -> createImageBitmap + OffscreenCanvas (resize + WebP/JPEG/PNG encode)
   │      -> Rust WASM: inspect_image(output) (verify 0 metadata leakage)
   └── 3. Batch Export
          -> Rust WASM: zip_begin / zip_add_file / zip_finish -> .zip Blob
```

## 2. Rust Workspace 模組設計

- **`crates/media-core`**（`#![forbid(unsafe_code)]`，零外部相依）
  - `format.rs`：Magic bytes 偵測與標頭解析（JPEG SOF0/SOF2、PNG IHDR、WebP VP8/VP8L/VP8X、GIF、BMP）。
  - `exif.rs`：TIFF Header（Little/Big Endian `II`/`MM`）與 IFD0 / ExifIFD / GPSIFD 解析器，萃取 `Make`、`Model`、`Software`、`DateTime`、`DateTimeOriginal` 與是否含 `GPS` 座標。
  - `strip.rs`：
    - 原則：移除能辨識人、地點與裝置的資料，保留決定畫面樣子的資料。
    - 方向（EXIF Orientation）：手機直拍的照片存成橫的，再用這個標籤轉正。移除原本的 EXIF 後，改寫入只含方向的最小 EXIF（26 bytes）；隱私掃描只在內容完全相同時才不列為隱私資訊。
    - `strip_jpeg()`：移除 `APP1`–`APP15` 與 `COM`，但保留 ICC 色彩描述檔（`APP2`）與 Adobe 色彩轉換標記（`APP14`）。掃描資料只複製到影像結尾（`EOI`），之後附加的檔案一律丟棄，例如動態照片的影片、第二張圖。HDR 增益圖也在其中，處理後只剩一般動態範圍。
    - `strip_png()`：保留關鍵區塊（`IHDR`、`PLTE`、`IDAT`、`IEND`）與視覺必要區塊（`tRNS`、`sRGB`、`gAMA`、`cHRM`、`iCCP`、`cICP`、`acTL`/`fcTL`/`fdAT`）；移除 `eXIf`、`tEXt`、`zTXt`、`iTXt`、`tIME`、`pHYs` 等中繼資料區塊。
    - `strip_webp()`：解析 RIFF 容器，移除 `EXIF` 與 `XMP ` chunk，保留 `ICCP`，更新 `VP8X` 旗標並重算 RIFF 總長度。
    - 色彩描述檔可能含螢幕或裝置的型號名稱（例如螢幕截圖），保留是為了不偏色；要連它一起去除，用「壓縮與轉檔」重新輸出。
  - `zip.rs`：純 Rust ZIP（Store method + IEEE 802.3 CRC-32）封裝器，無壓縮負擔（圖片本身已壓縮）且相容 macOS / Windows / Linux 內建解壓工具。
  - `json.rs`：輕量 JSON 序列化器，將 `InspectReport` 安全轉成 JSON 字串回傳給 JS Worker。
  - `gif_codec.rs`／`gif_compress.rs`：GIF 有損壓縮。
    - 解碼端處理 LZW、交錯、處置方式與透明；資料損壞時保留已解出的部分。畫布與單一影格都限制在 1,000 萬像素。
    - 播放兩遍：第一遍統計顏色並確認是否有像素會重新變透明，第二遍以共用調色盤輸出，記憶體只需要幾張畫布。
    - 沒有內容消失時只存變動區域，否則每格存完整內容並清除；重複影格合併成較長的顯示時間，總時間不變。
    - 「合併相近顏色」允許像素沿用左邊或上一格的顏色，誤差以原始顏色計算，不會逐格累積。
    - 指定大小由 `web/src/lib/gif-target.ts` 先降畫質、再縮尺寸，最多壓縮 8 次。工作放在獨立的 `gif.worker.ts`，取消時直接終止，不影響其他工具。
  - `gif_build.rs`：多張圖片合成 GIF。
    - 每張圖片各有自己的調色盤（最多 256 色）。不同照片的顏色差很多，共用一份會明顯失真。
    - 「照片」以 Floyd–Steinberg 混色，把顏色誤差分給旁邊的像素，減少漸層的色塊；「插圖、截圖」不混色，檔案較小。
    - 圖片逐張送入（`gif_begin`、`gif_add_frame`、`gif_finish`），記憶體只保留一張原圖與已壓縮的內容。
    - 找最接近的顏色時，依綠色由近往外找並提早停止，結果與逐一比對相同。`media-core` 以 `opt-level = 2` 編譯：1600 × 1200 一張由約 1.7 秒降到 0.75 秒，WASM 傳輸大小增加約 6 KB。
  - `svg.rs`：SVG 安全清理與最佳化（嚴格 XML tokenizer → 白名單清理 → 序列化，輸出前再以同一 tokenizer 重新解析確認合法）。
    - 移除整個子樹：`script`、`foreignObject`、`iframe`／`embed`／`object`、`metadata`、帶命名空間前綴（Inkscape／Sodipodi 等）與白名單外的元素；`use`／`image`／`feImage` 的 href 被移除後一併刪除。
    - 移除屬性：`on*` 事件、含 `javascript:`／`vbscript:` 的值、`xml:base`、非 `xlink`／`xml` 的命名空間屬性；`attributeName` 指向 `href`／`on*`／`style` 的動畫元素整個移除。
    - 引用：`href`／`xlink:href` 只保留 `#id`；`image`／`feImage` 另允許 `data:image/{png,jpeg,gif,webp,avif};base64`。所有 `url(...)`（屬性、`style` 屬性、`<style>`）只允許 `url(#id)`；`<style>` 含 `@import`、外部 url、`expression(`、反斜線跳脫等就整段移除。
    - 一律移除 DOCTYPE、處理指令（含 `xml-stylesheet`）、註解與非預定義實體（實體不展開，避免 billion laughs）；預設移除標籤之間的空白（文字元素與 `xml:space="preserve"` 內保留）。
    - 上限：20 MiB、巢狀 256 層、非 UTF-8 或格式錯誤直接拒絕，不做「盡量修好」的寬鬆解析。
    - 選用步驟（預設關閉）：最外層有可用的 `viewBox` 時移除 `width`／`height`、移除 `<title>`／`<desc>`、座標四捨五入（`svg_numbers.rs`）。
      - 相對路徑指令以「輸出累計到的位置」計算差值，不論路徑多長，誤差都不超過最後一位小數的一半。
      - 只處理座標與長度屬性；透明度、漸層位置、`transform`、以外框比例為單位的內容，以及會變成 0 的半徑或線寬都保留原值。檔案裡任何一層的 `viewBox` 小於 10，或 `transform` 把內容放大 2 倍以上時，整份檔案自動多留小數。
      - 介面顯示 gzip 後大小，並以 `<img>` 疊放原始檔與清理後版本供切換比對；圖片情境不會執行腳本或載入外部資源。
- **`crates/media-wasm`**（`cdylib`，目標 `wasm32-unknown-unknown`）
  - 提供極簡線性記憶體 ABI（`alloc`、`dealloc`、`inspect_image_json`、`strip_metadata_wasm`、`build_zip_wasm`、`clean_svg_wasm`／`svg_last_report`／`svg_last_error`、`gif_begin`／`gif_add_frame`／`gif_finish`、`last_output_ptr`、`last_output_len`），免除龐大 JS glue code，體積約 161 KiB（gzip 約 73 KB），無需外部工具即可直接以 `WebAssembly.instantiate` 載入。

### 圖片輸入與輸出大小

- SVG 由頁面先畫成 PNG 再交給 Worker（`rasterize-svg.ts`），因為 Worker 無法解碼 SVG。根元素會寫上明確的像素寬高，指定的輸出尺寸較大時直接以該尺寸繪製，最長邊上限 8192 px。
- 其他格式一律經由 `decode-image.ts` 解碼，失敗時顯示同一套中文說明。
- 每張上限 KB（`target-size.ts`）：先用品質 92% 輸出，超過才降品質，最低 50%；仍超過才縮小尺寸。PNG 等無損格式沒有品質設定，只能縮小尺寸。仍達不到上限時，保留最小的版本並告知使用者。
- 「開始處理」只處理設定改變、尚未完成或失敗的圖片；設定改回原本的值時，先前的結果重新適用。設定改變後，卡片會標示下載的是先前的結果，並提供「重新處理」。
- 單張裁切（`CropDialog.tsx`、`crop-box.ts`）：
  - 選取範圍以占原圖的比例儲存（0..1），畫成不同大小的 SVG 與相同尺寸的其他圖片才能沿用。它優先於整批的置中裁切，並且在旋轉與翻轉之前套用。
  - 證件照選項固定輸出像素（300 dpi），不受輸出尺寸設定影響；範圍比例不符時在範圍內重新取，人像不會變形。
  - 滑鼠與觸控可拖曳範圍、角與邊；鍵盤用方向鍵移動、用數字欄位改大小。
  - 比較視窗把原圖畫成與輸出相同的範圍與方向（`draw-plan.ts` 與 Worker 共用），兩邊才對得起來。
- 輸出格式支援（`image-encoders.ts`）：瀏覽器不支援 WebP 或 AVIF 編碼時不會報錯，而是改給 PNG。Worker 啟動時各試編一張 1×1 的圖，不支援的格式不能選；預設的 WebP 不支援時改用 JPEG。影片擷取畫面共用同一份結果。

### Favicon 圖示組

- `web/src/lib/favicon-kit.ts` 是檔名、尺寸、`site.webmanifest` 與 HTML 片段的唯一來源，測試確認片段引用的檔案與實際產生的檔案一致。
- 網頁圖示（`favicon.ico`、192、512）保留透明；`apple-touch-icon.png` 與 `icon-maskable-512.png` 鋪上使用者選的底色。maskable 圖案邊長最多 56%，正方形四角也落在直徑 80% 的安全圓內。
- 貼進 HTML 的值只有經 `encodeURIComponent` 的路徑與 `#rrggbb` 底色；網站名稱只寫進 JSON。
- 平台預覽是示意圖。檢查線上網站的圖示需要連外，不符合 `connect-src 'self'`，不提供。

### 音訊剪輯

- `web/src/lib/waveform.ts` 把整段音訊縮成 600 個峰值並畫成 SVG 路徑，顏色跟著主題變數走，切換深淺色不必重畫。
- 選取區間可拖曳、點擊或用鍵盤調整（方向鍵 0.1 秒、加 Shift 為 1 秒），與秒數欄位雙向同步。手機上左右拖曳是選取，上下仍可捲動頁面。
- 效果順序固定為倒轉 → 淡入淡出 → 調整音量，全部在寫入 16-bit PCM 時逐格計算，不另外複製音訊。
- 輸出格式：WAV 由 Rust 核心產生；M4A（AAC）與 Opus（Ogg）由 `audio-encode.ts` 以 WebCodecs 編碼、Mediabunny 封裝，按下產生才載入。
  - 以 `AudioEncoder.isConfigSupported` 實際詢問瀏覽器，不支援的格式不能選並說明原因。2026-12-22 查 MDN 資料：Chrome 與 Edge 94、Firefox 130（電腦版）、Safari 26 起有這個介面，Firefox 手機版沒有；AAC 還要看作業系統，例如 Linux 沒有。
  - 剪輯結果分段讀取、分段編碼，長錄音不必一次放進記憶體；只有 WAV 限制在 96 MB。
  - 超過雙聲道時混成立體聲；編碼器不收原本的取樣率時轉成 48 kHz。
  - 送進編碼器前先切成一次壓縮的長度（`audio-packets.ts`：AAC 1024 個取樣、Opus 20 毫秒）。WebKit 會把每段結果的時間記成送進去那一塊的開頭，送太長就不能拖曳進度。影片快速轉檔共用這個做法。
  - 不提供 MP3：常用編碼器 LAME 是 LGPL 授權。

### 離線使用

- `web/service-worker/sw.js` 是自己寫的 service worker，沒有使用外部套件；`web/service-worker/plugin.ts` 在建置後依實際輸出檔產生快取清單與版本。
- 開啟網站時會先存好程式、樣式、Rust 核心與 PDF 縮圖元件（約 4.2 MB，壓縮後約 1.5 MB）。去背引擎與模型合計約 19 MB，第一次使用去背才下載並保留。
- 首頁先向網路要最新版，連不上、伺服器錯誤或超過 4 秒才用快取，所以發布新版後重新整理就會看到。新版快取等舊分頁全部關閉後才接手，並清掉舊版。
- 授權聲明等文件頁不進快取，離線時看不到。
- 要停用時，部署一支會呼叫 `registration.unregister()` 並清除 `media-craft-` 快取的 `sw.js`；只刪除檔案不會移除使用者裝置上已安裝的版本。

## 3. 安全與效能基準

- **CSP（`<meta http-equiv="Content-Security-Policy">`）**：
  - `default-src 'self'`
  - `script-src 'self' 'wasm-unsafe-eval'`
  - `worker-src 'self' blob:`
  - `img-src 'self' blob: data:`
  - `style-src 'self' 'unsafe-inline'`
  - `connect-src 'none'`（核心隱私保證：瀏覽器底層阻擋任何對外 `fetch` / `XHR` / `WebSocket`）
  - `object-src 'none'; base-uri 'self'; form-action 'self'`
- **記憶體安全**：
  - 每次檔案處理結束後明確 `URL.revokeObjectURL` 釋放預覽記憶體，避免批次處理數十張圖時造成瀏覽器記憶體洩漏。
  - Rust 核心限制單檔處理上限（例如 100 MiB）與整數溢位保護（`checked_add` / `saturating_*`），防止畸形檔案造成 panic 或 OOM。
- **效能目標**：
  - 首頁 LCP < 1.5s、CLS = 0、TBT < 100ms。
  - `375×812` 手機與 `1280×800` 桌面 0 水平溢位，所有互動按鈕最小觸控高度 `>= 38px`。

## PDF 工具

使用固定版本的 `pdf-lib 1.17.1`（MIT），在專用 TypeScript Worker 解析與複製頁面。選用它是為了重組 PDF 頁面並保留頁面內容與尺寸。Rust 核心維持零外部相依。Vite 建置的 PDF Worker 約 435 KB，gzip 約 180 KB，首次產生 PDF 時才載入。

- 依清單順序讀取，每份可填 `1,3-5`。留白選取全部，依輸入順序保留每個頁碼的首次出現位置。遇到格式錯誤或加密檔案會顯示檔名並停止整次輸出。
- 合計上限 20 份、32 MiB 輸入、400 頁輸出。前端逾時 30 秒或使用者取消時終止 Worker。檔案與結果只在本機傳遞，沿用既有 CSP。
- 產生新文件，複製前移除頁面註解與附加動作。加密檔案、互動表單、註解、書籤及原文件簽章不在保留範圍。此功能提供頁面重組；獨立的 PDF 安全清理未驗收。

### 調整頁面

- `PdfPageGrid.tsx` 每頁一張卡片（排序介面在 `SortableCards.tsx`，與圖片合成 GIF 共用）：拖曳縮圖、按鈕或輸入頁次調整順序，也可旋轉與刪除，每一步都能復原。可加入多份檔案混合排列，合計 400 頁以內。
- 輸出仍由 `pdf-lib` 在 Worker 完成（`arrangePdf`）：旋轉只改頁面的角度設定，不重新繪製內容，畫質不變。
- 縮圖使用 [PDF.js 6.5.438](https://www.npmjs.com/package/pdfjs-dist/v/6.5.438)（`pdf-preview.ts`）：Apache-2.0，可商用，未修改原始碼；鎖定版本與完整性，2026-12-22 `npm audit` 無已知弱點。採用相容舊瀏覽器的版本，主程式與 Worker 合計約 1.86 MB（gzip 約 550 KB），加入 PDF 後才執行。
  - 捲到附近的頁面才畫，一次畫一頁。註解不畫，和輸出結果一致。
  - 掃描檔常用的 JBIG2 與 JPEG 2000 解碼器，以及勾選與數學符號用的兩個字型（Foxit，BSD 授權，合計 46 KB）一併收錄。沒有內嵌字型的中文檔需要字元對照表（168 個檔案，合計 1.7 MB），用到才下載；離線時若還沒下載過，那些文字在縮圖上會空白，不影響輸出。
  - 加密檔案在加入時就擋下，包含不用密碼就能看、但限制編輯的檔案。

### PDF 轉圖片

- `PdfToImages.tsx` 把選取的頁面各存成一張 JPEG 或 PNG。輸入頁碼或點縮圖都能選頁，兩邊會同步；單頁直接下載，多頁可打包成 ZIP。
- 沿用 `pdf-preview.ts` 的 PDF.js，以 96、150 或 300 dpi 重畫整頁。和合併不同的是，這裡會畫出註解與表單填寫的內容，縮圖也一樣。
- 單張上限 1,600 萬像素、任一邊 8,192 px，超過時縮小並說明有幾頁。一次輸出合計超過 256 MB 就停下來，已完成的頁面可以先下載。某一頁失敗時繼續轉其他頁，最後列出失敗的頁次。
- 畫面更新由瀏覽器控制，切到別的分頁時會暫停，切回來繼續。
- 不支援加密檔案，包含不用密碼就能看、但有限制的檔案。

### 壓縮 PDF

- `PdfCompress.tsx` 選檔與三種壓縮程度，`pdf-compress.ts` 在同一個 PDF Worker 裡執行。直接修改原文件，只換掉圖片，所以文字、連結、書籤、表單與文件資訊都保留。
- 圖片的像素上限以「放滿整頁」計算：畫質優先 200 dpi、建議 150 dpi、檔案最小 100 dpi，再存成 JPEG。長邊對長邊、短邊對短邊，切成長條的掃描檔不會被壓扁。沒有小一成以上就保留原圖。
- 只處理每色 8 位元的 RGB 與灰階圖片（JPEG，或 Flate 等無損壓縮，含 PNG 與 TIFF 的列差值）。CMYK、色盤、黑白傳真（CCITT、JBIG2）、JPEG 2000、顏色對調、以顏色當透明，以及和透明度混合過的圖片都不動；透明度本身也不動。
- PDF 不看 JPEG 裡的方向標記與色彩設定，瀏覽器會套用，所以解碼前先移除（`bareJpeg`），否則圖片會轉向或變色。
- 輸出沒有比原檔小時不提供下載。有數位簽章的檔案可以壓縮，但會提醒簽章失效。
- 上限 100 MB；大型文件要處理一陣子，所以不設逾時，改用進度與取消。單張超過 8,000 萬像素的圖片維持原樣。
- 「比較」逐頁對照前後畫質，左右對照的畫面（`SplitCompare.tsx`）和圖片比較共用。

### 圖片轉 PDF

- 沿用同一個 PDF Worker 與 `pdf-lib`，用現有 Rust WASM 檢查來源格式和標頭尺寸，逐張解碼 JPEG／PNG。Canvas 依照片方向重畫為 JPEG／PNG，輸出不帶入來源 EXIF 等中繼資料，並保留 PNG 透明區域。
- 每張一頁，依清單順序輸出。A4 固定直式，圖片等比例置中於 24 pt 邊界內。原圖模式以 96 dpi 換算頁面尺寸，圖片貼齊四邊。
- 合計最多 20 張、32 MiB、4,000 萬像素，單張最多 1,600 萬像素且每邊不超過 8,192 px。若任何圖片無法處理，整次停止並顯示檔名，可移除後重試。

## 圖片打碼

- `RedactWorkbench.tsx` 是介面，`redact.ts` 負責範圍與繪製。每一處遮蓋存成一筆資料（方框或筆刷路徑，座標以原圖像素計算），所以能移動、改大小、換樣式與復原；下載時才以原尺寸畫進圖片。預覽最長邊 2,048 px。
- 範圍往外取整數像素，邊緣不會露出原本的內容。輸出是重新繪製的圖片，不含被遮的內容、原始 EXIF、GPS 與縮圖。
- 馬賽克每格換成平均顏色，格子依選取範圍的短邊決定（細 6、中 4、粗 2.5 格，每格至少 8 px），框再大也不會變細。塗抹時筆刷常和文字一樣高，格子再加倍。
- 馬賽克仍可能被推算回來，所以預設是色塊，選馬賽克時提醒文字、號碼與條碼改用色塊。沒有提供模糊效果，因為更容易還原。
- 方框的拖曳、角落與方向鍵操作在 `AdjustableBox.tsx`，和裁切共用。選取方框後才會改到它的樣式，沒有選取時只影響下一處。
- 輸入限制和圖片修整相同（20 MiB、2,400 萬像素、單邊 8,192 px），輸出維持原格式與原尺寸。瀏覽器不支援 WebP 輸出時改存 PNG。

## 圖片修整

- 開啟 JPEG、PNG 或 WebP 時，沿用 Rust WASM 檢查實際格式與標頭尺寸。支援 20 MiB、2,400 萬像素及單邊 8,192 px 以內的原圖。在記憶體中等比縮至最長邊 2,048 px，按照片方向繪製後出圖為 PNG。
- 液化以筆刷中心和指標位移對附近像素做反向雙線性取樣。仿製每筆從筆畫開始前的畫面取樣，避免與筆刷範圍重疊時反覆複製新畫上的像素。
- 物件清除由使用者先塗選，獨立 Worker 用遮罩周圍的像素由外往內填補，再平滑填補區域。遮罩外的像素不會修改。適合小物件和單純背景，規律紋理或複雜背景可改用仿製。Worker 可停止，逾時 15 秒。
- 以每筆編輯記錄復原與重做，上限 12 筆或 48 MiB。提供符合視窗、150%、200% 畫布縮放、原圖比較和 PNG 下載。修整介面與清除 Worker 按需載入，圖片不離開瀏覽器。

本機 Chromium 於 375 px（觸控模擬）和 1280 px（滑鼠）使用 320×164 合成圖，驗證三種筆刷、復原重做、原圖、縮放與下載。清除按鈕至讀回像素約 62／61 ms，各一筆；2048×2048 合成圖小遮罩約 477 ms，一筆。兩種寬度無橫向溢位、檔案上傳、站外請求或 CSP 違規。[正式站 Chromium 驗收](evidence/media-live-20261214.md)通過，手機實機待驗。

## 首頁與功能分類

- 使用者想的是「要做什麼」，不是「哪個工具」。14 個工具能做 30 件事，其中不少藏在工具的模式裡，所以首頁直接列出功能（`features.ts`），側欄列工具（`modules.ts`）。兩邊用同一套分類、同一個順序：圖片、影片與 GIF、音訊、PDF、網站素材。跨類型的功能兩邊都列，例如圖片轉 PDF。
- **新增功能時**，要在 `features.ts` 加一筆：用動詞開頭的名稱、一句說明、可處理的檔案類型、其他說法。測試會檢查每個工具都有列到、名稱不重複。
- 進入方式有三種：直接點、搜尋、先放檔案再選。放檔案後只列出能處理「每一個」檔案的功能，選了就把檔案交給那個工具。
- 網址 `#pdf/export` 代表工具與模式。`ToolPane` 把模式、檔案與操作提示傳進工具：`useEntryMode` 在繪製時切換模式，`FilePicker` 等工具可以使用後才加入檔案，而且只加入一次。幾個功能共用同一個畫面時，上方會用一句話說明在哪個欄位操作。
- 設定太多時用 `Fold` 收合次要的項目：會直接影響結果、大多數人都要選的留在外面；收合的標題旁一定要顯示目前的值，使用者才知道有東西會影響結果。
- 搜尋先找每個詞都符合的功能；找不到時，把中文拆成兩個字一組比對，留下最接近的幾個，所以「照片去背景」也找得到「圖片去背」。

## 圖片浮水印

- 在主執行緒用 Canvas 逐張解碼 JPEG／PNG／WebP，依照片方向繪製後加上文字、圖片或商標浮水印，再依原格式重新編碼（JPEG、WebP 品質 0.92；瀏覽器不支援 WebP 編碼時改輸出 PNG）。重新編碼不帶入來源 EXIF 與 GPS。不新增依賴，也不新增 Worker。
- 位置可選九宮格或斜向（-30°）平鋪。字級以短邊百分比計算（1–20%，最小 8 px），文字最多 80 字，控制字元會換成空白。
- 圖片或商標可用 PNG、JPEG、WebP、SVG，20 MB 以內。長邊占照片短邊的 5–80%，維持原比例，離邊緣 3%。SVG 先畫成長邊 2,048 px 的 PNG，放在大照片上才清晰。
- 平鋪的格子和浮水印轉相同角度，長文字與寬商標不會互相重疊，最多 400 份。
- 預覽畫布最長邊 1,200 px，縮小後的照片會留著，調整設定時不必重新解碼。最多 20 張、合計 32 MiB，單張最多 2,400 萬像素且每邊不超過 8,192 px。任一張失敗就停止並顯示檔名。多張時以既有 WASM ZIP 打包，同名輸出自動加序號。

## 圖片拼貼與長圖

- 直向、橫向與格子三種排法由 `collage.ts` 計算位置，預覽與輸出共用。直向時所有圖片等寬，橫向時等高，都不變形。格子最後一列不滿時會加寬補滿；圖片可填滿（裁掉超出的部分）或完整放入。
- 圖片在 `collage.worker.ts` 解碼，一次只解一張原圖；畫面上只保留短邊 540 px 的預覽圖。輸出 JPEG 或 PNG，重新編碼不帶入來源 EXIF 與 GPS。
- 最多 30 張、合計 200 MB。輸出每邊最多 32,000 px、總共 6,400 萬像素，超過時等比例縮小並告知；裝置畫不出來時，改用每邊 16,000 px、1,600 萬像素再試一次。
- **接合截圖**（`screenshot-overlap.ts`）：每列取 32 個亮度值，找出兩張截圖重複的位置，切在重複部分的中間，避開標題列與輸入列。只比對相同寬度、順序相鄰的圖片，超過 1,600 萬像素的照片不比對。
- 接錯會讓內容不見，因此有疑慮就不接：重複部分不到畫面的 10%、兩端離畫面邊緣太遠、另一個位置也差不多吻合，或兩張截圖幾乎相同。介面會請使用者在預覽確認，也能關閉。順序相反時會提示反轉。

## 圖片合成 GIF

- `GifMaker.tsx` 收 JPEG、PNG、WebP，最多 100 張、合計 200 MB。可拖曳、用按鈕或輸入位置排序，也可依檔名排序。每張可用共用的停留時間，或自己設定（0.02–60 秒）。
- 尺寸比例以第一張為準，最長邊 16–1600 px，不放大第一張。比例不同的圖片可以留邊或裁切；留邊與透明處填入選定的顏色，或保持透明。
- 解碼、縮放與編碼都在 `gif.worker.ts` 執行，一次只解碼一張，取消時直接終止 Worker。張數乘以輸出像素超過 1 億時，先請使用者縮小尺寸或減少張數。
- 任何一張讀不到就停止，並顯示檔名。瀏覽器不套用 WebP 的旋轉標記，GIF 也依畫面看到的方向輸出。

## 圖片去背

- 圖片輸入沿用修整工具的檔案、像素上限和照片方向處理。JPEG／PNG／WebP 最大 20 MiB，單邊不超過 8,192 px，總計不超過 2,400 萬像素。預覽和透明 PNG 最長邊 2,048 px。支援 WASM SIMD 的瀏覽器以單執行緒 Worker 推論，取消或逾時 90 秒即終止。
- 使用 [U²-Net 小型模型](https://github.com/xuebinqin/U-2-Net)（Apache-2.0），[rembg 提供的 ONNX 檔](https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx) 與上游 MD5 一致，SHA-256 為 `309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8`。模型隨原始碼固定版本，授權見 web/public/licenses/U2Net.txt。
- [ONNX Runtime Web 1.31.1](https://github.com/microsoft/onnxruntime/tree/v1.31.1) 採 MIT，授權見 web/public/licenses/onnxruntime.txt 及[第三方聲明](https://github.com/microsoft/onnxruntime/blob/v1.31.1/ThirdPartyNotices.txt)。鎖定 npm 版本和完整性，僅載入 WASM 後端。模型 4,574,861 bytes、引擎 14,848,852 bytes，點擊去背才讀取同源靜態資源，兩者各低於 Pages 的 25 MiB 單檔上限。沿用既有 CSP，無外部推論 API 或執行期模型網址輸入。
- 320×320 RGB 推論產生柔邊遮罩，濾除兩端低信心水平的殘影。以遮罩乘上原始透明度，保留原有透明區。可切換原圖並手動擦除或還原，復原記錄最多 10 筆、48 MiB。模型偏向顯著主體，細髮、半透明材質或多個主體需檢查邊緣。
- 本機 Chromium 154 正式版建置，640×480 合成杯子在 375 px 深色觸控模擬與 1280 px 淺色滑鼠各一次，按下去背至結果約 2.9 秒。下載 PNG 保持 640×480，杯身中心不透明、背景與杯把內部透明。另測來源帶透明孔洞、兩支筆刷、復原、取消重試、錯誤檔和同源 GET。正式站、實機和自然照片品質待驗。

## 影片快速轉檔

- 「壓縮與轉檔」和「剪輯與變速」用同一套轉檔程式，但目的相反：壓縮預設縮小到 60%、最高 720p、30 fps；剪輯預設維持原畫質、原解析度與原影格率。兩邊的設定各自記住，切換模式不會互相影響。
- 原畫質：從頭開始剪、沒有旋轉或縮放、編碼也相同時，直接複製影像，畫質完全不變。從中間開始剪就重新編碼，因為畫面要從前一個完整影格解起，直接複製會把剪掉的內容留在檔案裡。重新編碼的位元率不低於原檔，原檔位元率低時最多加到 1.5 倍，見[實測](evidence/video-trim-quality-20261222.md)。
- 瀏覽器能以 WebCodecs 編碼所選格式時，`web/src/lib/video-fast.ts` 直接解碼、縮放、旋轉再編碼，不必等影片播放完。檔案無法解析或編碼失敗時，自動改用原本的即時錄製（`MediaRecorder`），由 `transcodeVideo` 決定。
- 變速（`video-speed.ts`）逐格改寫出現的時間。維持原畫質時每一格都保留，最高 60 fps；壓縮時照原影格率，加快後丟掉多的格，檔案大小才會接近目標。放慢一半以上時把一格拆成接續的兩格，避免編碼器因為每秒格數少而少給位元。
- 變速的聲音（`time-stretch.ts`）改變長度、保留音高：切成 40 毫秒的重疊小段（WSOLA），每段在前後 12 毫秒內找波形與音量最接得上的位置再交叉淡化。自行撰寫，沒有新增套件，品質與 ffmpeg 的 atempo 同一個水準。[驗收](evidence/video-speed-20261222.md)
- 播放器沒有畫面時（影像解不開、檔案讀不到，或根本沒有影像），`inspectVideo` 直接讀檔案找出編碼，`video-problem.ts` 組成說明並停用要用到畫面的功能；取出音訊不受影響。只看播放器有沒有報錯不夠：聲音能播、影像解不開時不會有錯誤，只有寬高是 0。
- 即時錄製也會先確認來源有畫面、聲音有啟動，錄完再確認檔案裡真的有畫面，任何一項不成立就顯示原因，不給壞檔案。見[驗收](evidence/video-undecodable-20261222.md)。
- 檔案的讀取與封裝使用 [Mediabunny 1.66.8](https://www.npmjs.com/package/mediabunny/v/1.66.8)：MPL-2.0，可商用，未修改原始碼；執行時沒有其他相依套件，只另外帶入兩個型別套件。鎖定版本與完整性，2026-12-22 `npm audit` 無已知弱點。獨立成 518,588 bytes（gzip 約 134 KB）的檔案，按下轉檔才讀取。
- 音訊在 MP4 用 AAC、WebM 與 MKV 用 Opus。瀏覽器沒有 AAC 編碼器時（例如 Linux），來源已是 AAC 就直接複製，否則改用瀏覽器有的編碼。需要重新編碼的環繞聲混成立體聲。
- 不變速時影格率只降不升；選「維持原影格率」時不指定，每一格的時間照原檔。來源檔的描述資料（可能含拍攝地點）不寫入輸出檔。
- 輸出先放在記憶體再下載，可處理的長度受裝置記憶體限制，與即時錄製相同。
- 本機 Chromium 157：1280×720、12 秒的 H.264／AAC 影片壓到 60% 約 1.9 秒，輸出 3.70 MB（目標 3.71 MB）。以 ffmpeg 讀取確認編碼、長度、影格數，並與即時錄製比對旋轉加翻轉後的方向一致。Firefox 與 WebKit 核心[已測](evidence/cross-browser-20261222.md)，Safari 與實體手機待驗。

## 合併影片

有兩種方式。全部影片的規格相同時預設**直接接合**，否則**重新壓縮**；介面會說明是哪一部、為什麼不能直接接合，使用者也可以自己改選重新壓縮。

### 直接接合

- `video-copy.ts` 不解碼，把壓縮好的影像與聲音依序放進新的檔案，畫面和來源逐格相同。
- 下列條件都符合才可以（`describeCopyProblem`）：
  - 尺寸、方向、像素比例、色彩與完整的解碼設定都相同。影像是 H.264、HEVC、VP8、VP9 或 AV1。
  - 每部的第一格都能獨立開始解碼（`startsIndependently`），而且開頭沒有藏著已經剪掉的畫面。
  - 沒有剪頭尾。直接接會把剪掉的內容留在檔案裡。
  - 保留聲音時，要全部都有聲音而且設定相同，或全部都沒有聲音；聲音比畫面晚開始或早結束，都不能超過 0.1 秒。
- 聲音一段約 0.02 秒，不能切開，所以每部的第一段緊接在前一部後面，誤差不超過半段。每部都重新對齊畫面，不會累積（`AudioSplicer`）。
- 輸出格式照來源：MP4 與 MOV 輸出 MP4，WebM 輸出 WebM；MKV 依影像格式決定。
- 上限同樣是 1.5 GB，來源檔的描述資料（可能含拍攝地點）也不寫入。[驗收](evidence/video-merge-copy-20261223.md)

### 重新壓縮

- `video-merge.ts` 依序解碼每部影片，換成同樣的尺寸與取樣率，再編碼成一個檔案。只在瀏覽器能以 WebCodecs 編碼時提供（MP4 H.264、WebM VP9），不使用即時錄製。按下合併或顯示縮圖時才讀取這段程式。
- 每部影片的長度取畫面與聲音中較長的那個：畫面先結束就停在最後一格，聲音先結束就補靜音。每部的第一格都是完整影格，可以直接跳到接合處。
- 聲音由 `audio-join.ts` 接成一條沒有中斷的 48 kHz 立體聲（來源全是 44.1 kHz 且輸出 AAC 時維持 44.1 kHz）。位置從總長度換算，不是逐部累加，所以接很多部也不會越差越多。單聲道兩邊都放，環繞聲混成立體聲，接合處各用 5 毫秒淡入淡出，避免爆音。送進編碼器前切成剛好一次壓縮的長度，原因同音訊剪輯。
- 取樣率轉換（`audio-resample.ts`）用加窗 sinc 內插。Mediabunny 內建的是直線內插，會多出雜音，而且遇到取樣率改變會報錯。
- 位元率依輸出尺寸與畫質計算，不超過來源中最高位元率的 1.5 倍。影格率照各部原本的，最高 60 fps；要把平均影格率告訴編碼器，否則有些編碼器一律當每秒 30 格，60 格的影片會變成兩倍大。
- 最多 30 部。輸出先放在記憶體，預估超過 1.5 GB 就不開始。來源檔的描述資料（可能含拍攝地點）不寫入輸出檔。
- 解不開的影片在加入時就用檔名說明原因，其他影片照常加入。[驗收](evidence/video-merge-20261223.md)
- **剪頭尾**（`TrimDialog.tsx`）：保留的範圍以播放器顯示的時間為準，記在每部影片上，換順序也跟著走。開始點不必在完整影格上，解碼時會從前一個完整影格解起，不輸出剪掉的畫面；重新編碼後，剪掉的內容不會留在檔案裡。
  - 時間軸的拖曳、鍵盤與觸控和音訊剪輯共用 `RangeSelector.tsx`，後面畫出影片各個時間的畫面。播放器無法預覽的影片仍然可以剪。
  - 每部至少留 0.2 秒；剪掉不到 0.05 秒當作沒有剪。[驗收](evidence/video-merge-trim-20261223.md)

## 第三方授權

- `web/scripts/third-party-notices.mjs` 依 `package-lock.json` 收集正式版相依套件的授權檔，產生 `web/public/licenses/npm-packages.txt`。Vite 壓縮會移除套件原始檔裡的授權註解，所以聲明必須另外發布。
- 套件內另外授權的元件（例如 PDF.js 的影像解碼器與字元對照表）列在腳本的 `BUNDLED_LICENSES`。
- 套件沒有附授權檔時建置會失敗，要在腳本的 `LICENSE_FALLBACK` 補上來源後才能通過。CI 以 `npm run check:licenses` 檢查。
- MPL-2.0 套件會另外列出原始碼位置；若日後修改了該套件的檔案，必須公開修改後的原始碼。
- ONNX Runtime 內含元件的聲明取自官方 `v1.31.1` 標籤的 `ThirdPartyNotices.txt`，升級引擎時要一起更新。

## 功能參考來源與界線

規劃功能時參考下列工具的公開說明（官網、README、說明頁）。只取用「提供哪些功能」這一層的想法，沒有閱讀或複製它們的原始碼，也不沿用介面配置、圖示、文案與品牌名稱。

| 工具 | 授權 | 參考的方向 |
|---|---|---|
| Squoosh | Apache-2.0 | 離線使用 |
| SVGOMG | MIT | 可單獨開關的最佳化選項、gzip 後大小 |
| Omniclip | MIT | 以 WebCodecs 在本機輸出影片 |
| AudioMass | MIT | 以波形圖選取區間 |
| OmniTools | MIT | 多工具的分類與搜尋 |
| RealFaviconGenerator | 核心套件 MIT | 可貼上的 HTML 與平台預覽 |
| ezgif | 未公開原始碼 | 指定 GIF 目標大小、減色與丟影格 |

- GPL／AGPL 專案（例如 MAZANOKE、VERT、BentoPDF）不列入參考範圍，也不得搬入其程式碼。
- 需要直接使用第三方程式碼時，只加入授權允許商用的套件，以相依套件的形式引用，並更新上節的授權聲明。
