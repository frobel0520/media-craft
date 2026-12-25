# 驗收：其他平台的貼圖與 LINE 表情貼

日期：2026-12-25

## 範圍

- 「LINE 貼圖製作」改名為「貼圖製作」，靜態貼圖多了「用在哪裡」：LINE 貼圖、LINE 表情貼、Telegram、WhatsApp、Discord 貼圖與 Discord 表情。
- 換平台只是重畫，不必重新去背。尺寸、格式、檔案大小與檔名都自動符合，張數不對時會說明還差幾張。

## 規格來源

| 平台 | 規格 | 來源 |
| --- | --- | --- |
| LINE 表情貼 | 180 × 180 PNG，8–40 張，另附 96 × 74 標籤 | LINE Creators Market [表情貼製作準則](https://creator.line.me/zh-hant/guideline/emoji/) |
| Telegram | PNG，一邊 512，512 KB 以內 | [Telegram 貼圖說明](https://core.telegram.org/stickers) |
| WhatsApp | 512 × 512 WebP，100 KB 以內，留邊 16 px，3–30 張，另附 96 × 96 圖示（50 KB 以內） | WhatsApp 官方[範例專案說明](https://github.com/WhatsApp/stickers) |
| Discord | 貼圖 320 × 320、512 KB 以內；表情 128 × 128、256 KB 以內 | [Discord 說明中心](https://support.discord.com/hc/en-us/articles/4402687377815) |

LINE 表情貼的檔名從 `001.png` 起，官方頁面的摘要沒有寫出來，是依其他製作工具的說明，待實際上傳確認。

## 結果

- 素材：4 張透明 PNG 與 1 張單色底 JPEG，都是程式畫的，其中一張加文字。
- 六種平台各打包一次，用 Pillow 核對尺寸、格式與大小，每一張都沒有碰到邊緣。最大的檔案：LINE 58 KB、表情貼 22 KB、Telegram 136 KB、WhatsApp 24 KB、Discord 貼圖 59 KB、Discord 表情 14 KB。
- Chromium 在 1280 與 375 px、Firefox 在 1280 px 六種都完成。WebKitGTK 在 375 px 完成五種；它不能輸出 WebP，所以 WhatsApp 會說明要換瀏覽器。
- 沒有橫向捲動，沒有站外請求。

## 過程中修正

正方形的貼圖在預覽框裡超出下緣，已改成縮到框內。

## 未驗證

沒有實際上傳到任何平台。Safari 沒有實機測試。
