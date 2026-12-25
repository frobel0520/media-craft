import type { Size } from './crop-box';
import { MAIN_IMAGE, STICKER, STICKER_COUNTS, STICKER_MARGIN, stickerName, TAB_IMAGE, type CountRule } from './sticker';

/** 要輸出的一種圖片。 */
export interface StickerImage {
  size: Size;
  /** 圖案和邊緣要留多少。 */
  margin: number;
  type: 'image/png' | 'image/webp';
  maxBytes: number;
}

export interface StickerPlatform {
  id: string;
  label: string;
  /** 一組可以有幾張。 */
  count: CountRule;
  max: number;
  image: StickerImage;
  /** 除了貼圖以外還要附上的圖片，用選定的那一張縮小，不放文字。 */
  extras: ReadonlyArray<StickerImage & { name: string; label: string }>;
  /** 第幾張的檔名，從 0 開始。 */
  fileName: (index: number) => string;
  zipName: string;
  /** 做好之後怎麼用。 */
  upload: string;
}

const KB = 1024;
const square = (side: number): Size => ({ width: side, height: side });
/** LINE 聊天室下方選貼圖時看到的小圖。 */
export const TAB = { name: 'tab.png', label: '聊天室標籤', size: TAB_IMAGE, margin: 2, type: 'image/png', maxBytes: 1024 * KB } as const;

/** WhatsApp 選貼圖組時看到的小圖。 */
export const TRAY = { name: 'tray.png', label: '貼圖組圖示', size: square(96), margin: 2, type: 'image/png', maxBytes: 50 * KB } as const;

/** 各平台公布的規格；來源見 docs/03-system-design.md 的「貼圖製作」。 */
export const PLATFORMS: readonly StickerPlatform[] = [
  {
    id: 'line', label: 'LINE 貼圖', count: { name: 'LINE', counts: STICKER_COUNTS }, max: 40,
    image: { size: STICKER, margin: STICKER_MARGIN, type: 'image/png', maxBytes: 1024 * KB },
    extras: [{ name: 'main.png', label: '主要圖片', size: MAIN_IMAGE, margin: 8, type: 'image/png', maxBytes: 1024 * KB }, TAB],
    fileName: (index) => stickerName(index), zipName: 'line-stickers.zip',
    upload: '在 LINE Creators Market 上傳 ZIP。',
  },
  {
    id: 'line-emoji', label: 'LINE 表情貼', count: { name: 'LINE 表情貼', min: 8, max: 40 }, max: 40,
    image: { size: square(180), margin: 4, type: 'image/png', maxBytes: 1024 * KB },
    extras: [TAB], fileName: (index) => stickerName(index, 3), zipName: 'line-emoji.zip',
    upload: '在 LINE Creators Market 選「表情貼」再上傳 ZIP。',
  },
  {
    id: 'telegram', label: 'Telegram 貼圖', count: { name: 'Telegram', min: 1, max: 120 }, max: 120,
    image: { size: square(512), margin: 4, type: 'image/png', maxBytes: 512 * KB },
    extras: [], fileName: (index) => stickerName(index), zipName: 'telegram-stickers.zip',
    upload: '解開 ZIP，在 Telegram 找 @Stickers，輸入 /newpack，再把圖片用「檔案」一張一張傳過去。',
  },
  {
    id: 'whatsapp', label: 'WhatsApp 貼圖', count: { name: 'WhatsApp', min: 3, max: 30 }, max: 30,
    image: { size: square(512), margin: 16, type: 'image/webp', maxBytes: 100 * KB },
    extras: [TRAY],
    fileName: (index) => stickerName(index, 2, 'webp'), zipName: 'whatsapp-stickers.zip',
    upload: 'WhatsApp 沒有上傳整組貼圖的網頁，要用能匯入 WebP 的貼圖 App 加進去。',
  },
  {
    id: 'discord', label: 'Discord 貼圖', count: { name: 'Discord', min: 1, max: 60 }, max: 60,
    image: { size: square(320), margin: 4, type: 'image/png', maxBytes: 512 * KB },
    extras: [], fileName: (index) => stickerName(index), zipName: 'discord-stickers.zip',
    upload: '解開 ZIP，在 Discord 的「伺服器設定 → 貼圖」一張一張上傳，需要管理權限。',
  },
  {
    id: 'discord-emoji', label: 'Discord 表情', count: { name: 'Discord', min: 1, max: 50 }, max: 50,
    image: { size: square(128), margin: 2, type: 'image/png', maxBytes: 256 * KB },
    extras: [], fileName: (index) => stickerName(index), zipName: 'discord-emoji.zip',
    upload: '解開 ZIP，在 Discord 的「伺服器設定 → 表情符號」上傳，需要管理權限。',
  },
];
