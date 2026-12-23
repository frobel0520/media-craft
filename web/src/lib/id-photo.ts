import type { Size } from './crop-box';
import type { Point } from './retouch';

/** 沖印的解析度，每吋的像素數。 */
export const PRINT_DPI = 300;

export const cmToPx = (cm: number) => Math.round((cm / 2.54) * PRINT_DPI);

export type IdSizeId = '2in' | '1in' | 'us' | 'custom';

export interface IdSize {
  id: IdSizeId;
  label: string;
  /** 公分。 */
  width: number;
  height: number;
  /** 規定的頭部長度（頭頂到下巴），公分。 */
  head?: { min: number; max: number };
}

/**
 * 2 吋依外交部領事事務局與內政部戶政司的相片規格，美國簽證依國務院的規格；
 * 來源見 docs/03-system-design.md 的「證件照」。
 */
export const ID_SIZES: readonly IdSize[] = [
  { id: '2in', label: '2 吋（3.5 × 4.5 公分）', width: 3.5, height: 4.5, head: { min: 3.2, max: 3.6 } },
  { id: '1in', label: '1 吋（2.8 × 3.5 公分）', width: 2.8, height: 3.5 },
  { id: 'us', label: '美國簽證（5 × 5 公分）', width: 5.08, height: 5.08, head: { min: 2.5, max: 3.5 } },
  { id: 'custom', label: '自訂尺寸', width: 3, height: 4 },
];

/** 自訂尺寸的範圍，最大的一張仍放得進 4 × 6 吋。 */
export const MIN_CM = 1.5;
export const MAX_CM = 9.5;

export interface Oval {
  /** 占照片高度的比例。 */
  top: number;
  height: number;
}

/** 對齊頭部用的橢圓：高度取規定範圍的中間值。 */
export function headOval({ height, head }: IdSize): Oval {
  const share = head ? (head.min + head.max) / 2 / height : 0.72;
  // 頭小的規格，頭頂上方要留多一點。
  return { top: share < 0.65 ? 0.14 : 0.1, height: share };
}

/** 4 × 6 吋相紙。 */
const PAPER = { long: 6 * PRINT_DPI, short: 4 * PRINT_DPI };
/** 沖印時相紙邊緣常被裁掉一點，所以離邊 3 公釐。 */
const MARGIN = cmToPx(0.3);
/** 兩張之間留 2 公釐，方便剪。 */
const GAP = cmToPx(0.2);

export interface Sheet extends Size {
  photo: Size;
  /** 每一張照片的左上角。 */
  spots: readonly Point[];
}

/** 排滿一張 4 × 6 吋：直放與橫放取張數多的，置中。 */
export function layoutSheet(photo: Size): Sheet {
  const fit = (width: number, height: number): Sheet => {
    const columns = Math.max(1, Math.floor((width - 2 * MARGIN + GAP) / (photo.width + GAP)));
    const rows = Math.max(1, Math.floor((height - 2 * MARGIN + GAP) / (photo.height + GAP)));
    const left = Math.round((width - columns * (photo.width + GAP) + GAP) / 2);
    const top = Math.round((height - rows * (photo.height + GAP) + GAP) / 2);
    const spots = Array.from({ length: columns * rows }, (_, index) => ({
      x: left + (index % columns) * (photo.width + GAP),
      y: top + Math.floor(index / columns) * (photo.height + GAP),
    }));
    return { width, height, photo, spots };
  };
  const across = fit(PAPER.long, PAPER.short);
  const upright = fit(PAPER.short, PAPER.long);
  return upright.spots.length > across.spots.length ? upright : across;
}

/** 白底照片印在白紙上看不出邊界，所以每張外面畫一圈細線當裁切線。 */
export function drawSheet(ctx: CanvasRenderingContext2D, portrait: CanvasImageSource, { width, height, photo, spots }: Sheet, scale = 1): void {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#9aa0a6';
  const line = 1 / Math.min(1, scale);
  for (const { x, y } of spots) {
    ctx.fillRect(x - line, y - line, photo.width + 2 * line, photo.height + 2 * line);
    ctx.drawImage(portrait, x, y, photo.width, photo.height);
  }
  ctx.restore();
}

/**
 * 在 JPEG 開頭寫入解析度，印出來才會是正確的公分數。
 * 瀏覽器輸出的 JPEG 都以 JFIF 區段開頭；不是的話原樣回傳。
 */
export function setJpegDpi(jpeg: Uint8Array<ArrayBuffer>, dpi: number): Uint8Array<ArrayBuffer> {
  const isJfif = jpeg[0] === 0xff && jpeg[1] === 0xd8 && jpeg[2] === 0xff && jpeg[3] === 0xe0
    && String.fromCharCode(...jpeg.subarray(6, 10)) === 'JFIF';
  if (!isJfif) return jpeg;
  const output = jpeg.slice();
  output.set([1, dpi >> 8, dpi & 255, dpi >> 8, dpi & 255], 13);
  return output;
}
