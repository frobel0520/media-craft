# 驗收：其他平台會動的貼圖與表情貼

日期：2026-12-25

## 範圍

會動的貼圖也有「用在哪裡」，支援 LINE 貼圖、LINE 表情貼、Telegram、WhatsApp 與 Discord。圖片套動作，或用 GIF 與影片的一段；尺寸、格式、長度、檔案大小與檔名自動符合。

| 平台 | 規格 | 來源 |
| --- | --- | --- |
| LINE 表情貼 | 180 × 180 APNG，5–20 格，4 秒以內，300 KB 以內，8–40 張 | LINE Creators Market [動態表情貼製作準則](https://creator.line.me/zh-hant/guideline/animationemoji/) |
| Telegram | 512 × 512 WebM（VP9），沒有聲音，3 秒以內，每秒 30 格以內，256 KB 以內 | [Telegram 貼圖說明](https://core.telegram.org/stickers) |
| WhatsApp | 512 × 512 會動的 WebP，500 KB 以內，10 秒以內，每格 8 毫秒以上，留邊 16 px，3–30 張 | WhatsApp 官方[範例專案說明](https://github.com/WhatsApp/stickers) |
| Discord | 320 × 320 APNG，512 KB 以內，5 秒以內 | [Discord 說明中心](https://support.discord.com/hc/en-us/articles/4402687377815) |

為了不用光記憶體，Telegram、WhatsApp 與 Discord 一次最多做 24 張。

## 結果

素材：2 張透明 PNG（跳動加文字、轉圈）、1 張單色底 JPEG、1 個 GIF、1 部影片，都是程式畫的。檔案用 Pillow 與 ffmpeg 讀回，每一格都是透明背景，圖案沒有碰到邊緣。

| 平台 | Chromium 1280 px | Firefox 1280 px | WebKitGTK 375 px |
| --- | --- | --- | --- |
| LINE 表情貼 | 最大 206 KB | 完成 | 完成 |
| Telegram | 12–20 格，最長 3 秒，最大 234 KB | 最大 180 KB | 最大 27 KB，看得出色塊 |
| WhatsApp | 最大 335 KB，每格 50–200 毫秒 | 最大 329 KB | 不能輸出 WebP，會說明要換瀏覽器 |
| Discord | 最大 428 KB | 完成 | 最大 374 KB |

- 換平台時，圖片直接沿用；影片與 GIF 只有長度上限或大小不同時才重新取格。
- 5 張貼圖打包約 1 至 9 秒。沒有橫向捲動，沒有站外請求。

## 已知限制

- WebKitGTK 的 VP9 編碼不理會要求的位元率，Telegram 貼圖的顏色有色塊；調高位元率也沒有改變。Safari 的編碼方式不同，沒有實機測試。
- 沒有實際上傳到任何平台。
