import type { Size } from './crop-box';
import { A4 } from './label-sheet';
import type { PaperId, ScanEffect } from './scan-flatten';
import { drawWatermark, normalizeWatermarkText } from './watermark';

/** 證件影本：把證件照實際大小排在 A4 上，再蓋上用途。單位都是公釐。 */

export type CardKind = 'card' | 'passport' | 'other';
export const CARD_KINDS: ReadonlyArray<{ id: CardKind; label: string; paper: PaperId; size: Size | null }> = [
  { id: 'card', label: '身分證、健保卡、駕照', paper: 'card', size: { width: 85.6, height: 53.98 } },
  { id: 'passport', label: '護照', paper: 'passport', size: { width: 125, height: 88 } },
  // 大小不一定，照照片的比例放大到半頁以內。
  { id: 'other', label: '存摺或其他證件', paper: 'auto', size: null },
];

export const COPY_MAX_FILES = 8;
export const COPY_MAX_TEXT = 40;
/** 卡片的圓角。照片裡的角落是桌面，要留白。 */
const CARD_RADIUS = 3.18;
const HALF_PAGE = { width: 170, height: 120 };
const GAP = 12;
/** 上下至少留這麼多，印表機印不到紙邊。 */
const MARGIN = 12;
const FRAME = '#b4b9c2';

export interface CopyLook {
  kind: CardKind;
  /** 1 是實際大小。 */
  scale: number;
  sideBySide: boolean;
  effect: ScanEffect;
  mark: { text: string; color: string; opacity: number; /** 佔證件短邊的百分比。 */ size: number };
}

export interface Placed extends Size { index: number; page: number; x: number; y: number }

const kindOf = (kind: CardKind) => CARD_KINDS.find(({ id }) => id === kind)!;
export const paperOf = (kind: CardKind) => kindOf(kind).paper;

/** 印出來多大。`flat` 是拉正後的像素大小，只看比例與方向。 */
export function printedSize(flat: Size, { kind, scale, sideBySide }: Pick<CopyLook, 'kind' | 'scale' | 'sideBySide'>): Size {
  const { size } = kindOf(kind);
  const ratio = flat.width / flat.height;
  if (!size) {
    const width = Math.min(sideBySide ? (A4.width - MARGIN * 2 - GAP) / 2 : HALF_PAGE.width, HALF_PAGE.height * ratio);
    return { width, height: width / ratio };
  }
  const [long, short] = [size.width * scale, size.height * scale];
  return ratio < 1 ? { width: short, height: long } : { width: long, height: short };
}

/** 兩張並排放得下嗎。 */
export const fitsSideBySide = ({ kind, scale }: Pick<CopyLook, 'kind' | 'scale'>) => {
  const { size } = kindOf(kind);
  return !size || size.width * scale * 2 + GAP <= A4.width - MARGIN;
};

/** 由上到下排，並排時一排兩張；放不下就換頁。每一頁都置中。 */
export function placeCards(sizes: readonly Size[], sideBySide: boolean): Placed[] {
  const rows: Array<{ indexes: number[]; width: number; height: number }> = [];
  for (let index = 0; index < sizes.length; index += sideBySide ? 2 : 1) {
    const indexes = sideBySide && index + 1 < sizes.length ? [index, index + 1] : [index];
    rows.push({ indexes, width: indexes.reduce((sum, at) => sum + sizes[at]!.width, GAP * (indexes.length - 1)), height: Math.max(...indexes.map((at) => sizes[at]!.height)) });
  }
  const pages: Array<{ rows: typeof rows; height: number }> = [];
  for (const row of rows) {
    const last = pages.at(-1);
    if (last && last.height + GAP + row.height <= A4.height - MARGIN * 2) {
      last.rows.push(row);
      last.height += GAP + row.height;
    } else pages.push({ rows: [row], height: row.height });
  }
  return pages.flatMap(({ rows: own, height }, page) => {
    let top = (A4.height - height) / 2;
    return own.flatMap((row) => {
      let left = (A4.width - row.width) / 2;
      const placed = row.indexes.map((index) => {
        const size = sizes[index]!;
        const place = { index, page, x: left, y: top + (row.height - size.height) / 2, ...size };
        left += size.width + GAP;
        return place;
      });
      top += row.height + GAP;
      return placed;
    });
  });
}

/** 要蓋在證件上的字；沒有輸入時是空字串，不蓋。`day` 是要一起寫上的日期。 */
export function copyText(text: string, day: Date | null): string {
  const words = normalizeWatermarkText(text);
  if (!words || !day) return words;
  return `${words} ${day.getFullYear()}/${String(day.getMonth() + 1).padStart(2, '0')}/${String(day.getDate()).padStart(2, '0')}`;
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 畫一張證件，占滿 `width` × `height`。字和證件合成同一張圖，不能單獨刪掉。 */
export function drawCard(context: Context2D, picture: CanvasImageSource, { width, height }: Size, { kind, scale, mark }: Omit<CopyLook, 'effect' | 'sideBySide'>) {
  const { size } = kindOf(kind);
  const mm = size ? Math.max(width, height) / (size.width * scale) : Math.max(width, height) / HALF_PAGE.width;
  const line = Math.max(1, mm * 0.2);
  context.save();
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.beginPath();
  context.roundRect(line / 2, line / 2, width - line, height - line, kind === 'card' ? CARD_RADIUS * scale * mm : 0);
  context.save();
  context.clip();
  context.imageSmoothingQuality = 'high';
  context.drawImage(picture, 0, 0, width, height);
  if (mark.text) {
    drawWatermark(context, width, height, {
      mark: { kind: 'text', text: mark.text, color: mark.color, scale: mark.size, shadow: false, halo: true }, opacity: mark.opacity, position: 'tile',
    });
  }
  context.restore();
  context.strokeStyle = FRAME;
  context.lineWidth = line;
  context.stroke();
  context.restore();
}
