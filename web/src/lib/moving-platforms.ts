import { MAIN_IMAGE, STICKER_MARGIN, stickerName, type CountRule } from './sticker';
import { MOVING_COUNTS, MOVING_MAX, MOVING_MAX_BYTES, MOVING_SECONDS, MOVING_STICKER } from './sticker-motion';
import { TAB, TRAY, type StickerImage } from './sticker-platforms';
import type { Size } from './crop-box';

export interface MovingImage {
  size: Size;
  margin: number;
  format: 'apng' | 'webp' | 'webm';
  maxBytes: number;
}

export interface MovingPlatform {
  id: string;
  label: string;
  count: CountRule;
  /** 每一格都留在記憶體，所以一次最多做 24 張；表情貼比較小，可以到 40 張。 */
  max: number;
  image: MovingImage;
  /** 另外附上的會動的主要圖片。 */
  main: MovingImage | null;
  /** 另外附上的靜態圖片。 */
  still: (StickerImage & { name: string; label: string }) | null;
  /** 影片與 GIF 最多取幾秒。 */
  longest: number;
  /** 平台一直重複播放；否則要指定播幾次，總長有上限。 */
  loops: boolean;
  /** 影片去背後的大小，留到剛好夠用就好，才不會用光記憶體。 */
  side: number;
  fileName: (index: number) => string;
  zipName: string;
  upload: string;
}

const square = (side: number): Size => ({ width: side, height: side });

/** 各平台會動的貼圖的規格，上限用十進位比較保險；來源見 docs/03-system-design.md 的「會動的貼圖」。 */
export const MOVING_PLATFORMS: readonly MovingPlatform[] = [
  {
    id: 'line', label: 'LINE 貼圖', count: { name: 'LINE', counts: MOVING_COUNTS }, max: MOVING_MAX,
    image: { size: MOVING_STICKER, margin: STICKER_MARGIN, format: 'apng', maxBytes: MOVING_MAX_BYTES },
    main: { size: MAIN_IMAGE, margin: 8, format: 'apng', maxBytes: MOVING_MAX_BYTES }, still: TAB,
    longest: MOVING_SECONDS, loops: false, side: 340, fileName: (index) => stickerName(index), zipName: 'line-animated-stickers.zip',
    upload: '在 LINE Creators Market 選「動態貼圖」再上傳 ZIP。',
  },
  {
    id: 'line-emoji', label: 'LINE 表情貼', count: { name: 'LINE 表情貼', min: 8, max: 40 }, max: 40,
    image: { size: square(180), margin: 4, format: 'apng', maxBytes: 300_000 }, main: null, still: TAB,
    longest: MOVING_SECONDS, loops: false, side: 240, fileName: (index) => stickerName(index, 3), zipName: 'line-animated-emoji.zip',
    upload: '在 LINE Creators Market 選「動態表情貼」再上傳 ZIP。',
  },
  {
    id: 'telegram', label: 'Telegram 貼圖', count: { name: 'Telegram', min: 1, max: MOVING_MAX }, max: MOVING_MAX,
    image: { size: square(512), margin: 4, format: 'webm', maxBytes: 256_000 }, main: null, still: null,
    longest: 3, loops: true, side: 440, fileName: (index) => stickerName(index, 2, 'webm'), zipName: 'telegram-video-stickers.zip',
    upload: '解開 ZIP，在 Telegram 找 @Stickers，輸入 /newvideo，再把影片用「檔案」一個一個傳過去。',
  },
  {
    id: 'whatsapp', label: 'WhatsApp 貼圖', count: { name: 'WhatsApp', min: 3, max: MOVING_MAX }, max: MOVING_MAX,
    image: { size: square(512), margin: 16, format: 'webp', maxBytes: 500_000 }, main: null, still: TRAY,
    longest: MOVING_SECONDS, loops: true, side: 440, fileName: (index) => stickerName(index, 2, 'webp'), zipName: 'whatsapp-animated-stickers.zip',
    upload: 'WhatsApp 沒有上傳整組貼圖的網頁，要用能匯入 WebP 的貼圖 App 加進去。同一組不能混用靜態貼圖。',
  },
  {
    id: 'discord', label: 'Discord 貼圖', count: { name: 'Discord', min: 1, max: MOVING_MAX }, max: MOVING_MAX,
    image: { size: square(320), margin: 4, format: 'apng', maxBytes: 512_000 }, main: null, still: null,
    longest: MOVING_SECONDS, loops: true, side: 340, fileName: (index) => stickerName(index), zipName: 'discord-animated-stickers.zip',
    upload: '解開 ZIP，在 Discord 的「伺服器設定 → 貼圖」一張一張上傳，需要管理權限。',
  },
];
