# 05 — 功能盤點與路線圖

更新：2026-12-23。現階段以強化功能為主；上架與營收是長遠目標，先記錄、不排程。

## 1. 現有功能

| 工具 | 可以做什麼 | 目前的限制 |
| --- | --- | --- |
| 圖片壓縮與轉檔 | 8 種輸入（含 SVG）轉 6 種輸出；品質或每張上限 KB；指定最長邊、寬、高或百分比；單張自由裁切（常用比例、證件照尺寸）、整批置中裁切、旋轉、翻轉；檔名規則；前後比較；ZIP | WebP 與 AVIF 依瀏覽器支援 |
| 圖片壓縮與轉檔：只清除隱私資訊 | 不重新壓縮，移除相機、時間、GPS 與附加影片，保留方向與色彩 | 只支援 JPEG、PNG、WebP |
| 圖片去背 | 本機模型自動去背，筆刷擦除與還原，輸出透明 PNG | 最長邊 2048 px；第一次要下載約 20 MB 模型 |
| 圖片修整 | 液化推移、仿製、移除物件、復原與重做、縮放 | 只輸出 PNG |
| 圖片拼貼與長圖 | 直向長圖、橫向並排、格子拼貼；自動接合重複的截圖；間距、底色、格子形狀；輸出 JPEG 或 PNG | 30 張、合計 200 MB；輸出最多 6,400 萬像素 |
| 圖片浮水印 | 文字、圖片或商標（PNG、SVG、JPEG、WebP），9 個位置或斜向平鋪，一次 20 張，ZIP | 一次一種浮水印 |
| SVG 清理與壓縮 | 安全清理、選用最佳化、gzip 後大小、前後比較、ZIP | |
| 網站圖示 Favicon | 一張圖片（含 SVG）產生整組圖示、`site.webmanifest` 與 HTML，附平台預覽 | |
| 影片壓縮與轉檔 | 依比例或位元率壓縮；MP4、WebM、MKV；維持原畫質剪片段、變速、旋轉、翻轉；轉 GIF；取出音訊；擷取封面 | 一次一部；只能處理瀏覽器播得動的檔案 |
| 合併影片 | 多部影片依序接成一部；尺寸、方向、影格率與格式可以不同；排序、輸出尺寸、留黑邊或裁切、畫質、是否保留聲音；MP4 或 WebM | 30 部；輸出約 1.5 GB；一律重新編碼；要有 WebCodecs |
| GIF 壓縮 | 無損精簡、指定檔案大小、自訂寬度、顏色與影格數 | |
| 圖片合成 GIF | 多張 JPEG、PNG、WebP 依序合成；排序、每張停留時間、尺寸、留邊或裁切、透明背景、重播一次或不停 | 100 張、合計 200 MB；最長邊 1600 px；每張固定 256 色 |
| 音訊剪輯 | 波形選取、淡入淡出、調整音量、倒轉、試聽；輸出 WAV、M4A、Opus | M4A 與 Opus 依瀏覽器支援 |
| PDF 工具 | 合併、擷取頁面、逐頁旋轉、刪除與排序（有縮圖）、圖片轉 PDF、PDF 轉 JPEG 或 PNG | 合併與排序：20 份、32 MB、400 頁；轉圖片：一份、100 MB、一次 400 頁 |

共用：首頁列出全部功能、先放檔案再選功能、功能搜尋、檔案不上傳、開啟過一次後可離線使用、每個工具與模式有自己的網址、拖放與貼上、深淺色主題。

## 2. 後續功能候選

依「常用程度高、不必加新套件」排序，實作前由 Owner 挑選。

| 順序 | 功能 | 補上什麼 | 做法與規模 |
| --- | --- | --- | --- |
| 1 | 合併影片時剪掉每部的頭尾 | 現在要先到「影片壓縮與轉檔」逐部剪好 | 沿用現有的時間選取；中 |
| 2 | 規格相同的影片直接接合 | 現在一律重新編碼；直接接畫質不變，也快很多 | 要逐項確認編碼設定相同，不同就照舊；中 |

- 不做 MP3 輸出：常用編碼器 LAME 是 LGPL 授權，以 M4A 或 Opus 代替。
- HEIC 輸入維持暫緩，原因見 [`progress.md`](../progress.md#暫緩)。

### 使用體驗待改善

- 補測 Safari、實體手機與螢幕報讀軟體（[Firefox 與 WebKit 核心已測](evidence/cross-browser-20261222.md)）。

## 3. 長遠目標：上架與營收（暫緩）

以下是 2026-12-22 查到的規定，恢復時要重新確認。

### 上架順序

1. **加到主畫面的網頁版**：現在就能用，沒有費用。缺少引導使用者安裝的說明。
2. **Microsoft Store**：個人帳號免費，網頁應用打包後即可送審，後台有下載與使用報表。這些數據不能抵 Google Play 的測試要求。（[打包說明](https://learn.microsoft.com/microsoft-edge/progressive-web-apps/how-to/microsoft-store)、[報表](https://learn.microsoft.com/partner-center/insights/acquisitions-report)）
3. **Google Play**：一次性 US$25。
   - 新的個人帳號要先找 12 位測試者連續加入 14 天，才能申請正式發布。（[測試要求](https://support.google.com/googleplay/android-developer/answer/14151465)）
   - 商店頁會公開開發者姓名、國家與 email；有營利時還要公開完整地址。（[帳號資訊](https://support.google.com/googleplay/android-developer/answer/13628312)）
   - 網頁打包要在網站放 `.well-known/assetlinks.json`。（[Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity/android-for-web-devs)）
4. **App Store**：每年 US$99，與零月費原則衝突，要 Owner 另外決定。需要 Mac 與 Xcode，而且審核準則 4.2 會退回只是包裝網站的 App。（[費用](https://developer.apple.com/programs/enroll/)、[審核準則](https://developer.apple.com/app-store/review/guidelines/)）

Android 自 2027 年起會分批要求所有安裝來源的開發者驗證身分，網頁版不受影響。（[公告](https://developer.android.com/blog/posts/android-developer-verification-2027)）

### 上架前的缺口

- 隱私權政策頁（各商店都要求，也適合提早做）。
- 商店截圖與說明文字。
- 實體手機驗收。

### 營收順序

1. **Google Search Console**：先知道有沒有人搜尋得到，不必在網站放追蹤程式。
2. **贊助連結**：不影響隱私承諾，也不必改 CSP。
3. **教學文章**：累積搜尋流量，也是申請廣告的前提。
4. **Google AdSense**：流量足夠才評估，而且只放在與工具分開的文章頁。

**界線**：工具頁永遠不放廣告，也不連到外部服務。AdSense 只支援以 nonce 設定的 CSP（[說明](https://support.google.com/adsense/answer/16283098)），和本專案的 `connect-src 'self'` 不相容；放進工具頁會讓「檔案不會上傳」無法由瀏覽器驗證。`pages.dev` 子網域能否通過申請不確定，自訂網域有年費，兩者都要 Owner 決定。
