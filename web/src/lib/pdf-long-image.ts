import type { Box, Size } from './crop-box';
import { NO_MARGINS, trimmedBox, type Margins } from './pdf-trim';

export type LongGap = 'line' | 'space' | 'none';
export interface LongOptions {
  /** 圖片的寬度，單位是像素。 */
  width: number;
  gap: LongGap;
  /** 每張最多接幾頁；0 是放得下就接。 */
  perImage: number;
}
/** 一頁有多大，以及四周的白邊；單位是點。空白頁的白邊是 null，不裁白邊時是 undefined。 */
export interface LongPage {
  page: number;
  size: Size;
  margins?: Margins | null;
}
export interface LongPart {
  page: number;
  /** 取頁面的哪一塊，單位是點。 */
  box: Box;
  /** 畫在圖片的哪個高度，單位是像素。 */
  y: number;
  height: number;
}
export interface LongImage extends Size {
  parts: LongPart[];
  /** 單獨一頁就超過上限，所以縮小了。 */
  reduced: boolean;
  /** 頁面之間空多少；0 是不空。 */
  gap: number;
}

/** 再長的話，有些手機打不開或畫不出來。 */
export const LONG_MAX_SIDE = 16_000;
export const LONG_MAX_PIXELS = 16_000_000;
/** 裁白邊時，內容旁邊留多寬，單位是點。 */
const KEEP = 16;

/** 決定每一頁取哪一塊、接在哪一張圖片的什麼位置。 */
export function planLong(pages: readonly LongPage[], { width, gap: style, perImage }: LongOptions): LongImage[] {
  const inked = pages.filter(({ margins }) => margins !== null);
  const kept = inked.length ? inked : pages;
  const spare = (side: number) => Math.max(0, side - KEEP);
  // 左右一起裁一樣寬，每一頁的字才會一樣大；上下各裁各的。
  const left = Math.min(...kept.map(({ margins }) => spare((margins ?? NO_MARGINS).left)));
  const right = Math.min(...kept.map(({ margins }) => spare((margins ?? NO_MARGINS).right)));
  const gap = style === 'none' ? 0 : Math.round(width / 45);
  const limit = Math.min(LONG_MAX_SIDE, Math.floor(LONG_MAX_PIXELS / width));
  const items = kept.map(({ page, size, margins }) => {
    const { top, bottom } = margins ?? NO_MARGINS;
    const box = trimmedBox(size, { left, right, top: spare(top), bottom: spare(bottom) });
    return { page, box, height: Math.max(1, Math.round((width * box.height) / box.width)) };
  });

  const fill = (tallest: number) => {
    const groups: Array<{ items: typeof items; height: number }> = [];
    for (const item of items) {
      const last = groups.at(-1);
      if (last && last.height + gap + item.height <= tallest && !(perImage && last.items.length >= perImage)) {
        last.items.push(item);
        last.height += gap + item.height;
      } else groups.push({ items: [item], height: item.height });
    }
    return groups;
  };
  let groups = fill(limit);
  if (!perImage && groups.length > 1) {
    // 張數不變的情況下，讓每一張差不多長，最後一張才不會只剩一頁。
    let [low, high] = [1, limit];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (fill(middle).length <= groups.length) high = middle;
      else low = middle + 1;
    }
    groups = fill(low);
  }
  return groups.map(({ items: own, height }) => {
    const scale = Math.min(1, limit / height);
    let y = 0;
    const parts = own.map((item) => {
      const part = { page: item.page, box: item.box, y, height: Math.max(1, Math.round(item.height * scale)) };
      y += item.height + gap;
      return part;
    });
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), parts, reduced: scale < 1, gap };
  });
}

/** 把一張長圖的每一頁畫上去。`paint` 用指定的解析度畫出整頁。 */
export async function drawLong(
  { width, height, parts, gap }: LongImage, { type, quality, line }: { type: 'image/jpeg' | 'image/png'; quality: number; line: boolean },
  paint: (page: number, dpi: number) => Promise<{ blob: Blob; scale: number }>, onPage: () => void,
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  try {
    [canvas.width, canvas.height] = [width, height];
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('瀏覽器無法繪製圖片');
    context.imageSmoothingQuality = 'high';
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    for (const [index, { page, box, y, height: tall }] of parts.entries()) {
      const { blob, scale } = await paint(page, (width / box.width) * 72);
      const bitmap = await createImageBitmap(blob);
      try {
        context.drawImage(bitmap, box.x * scale, box.y * scale, box.width * scale, box.height * scale, 0, y, width, tall);
      } finally {
        bitmap.close();
      }
      if (line && gap && index) {
        const thick = Math.max(1, Math.round(width / 540));
        context.fillStyle = '#c4c9d0';
        context.fillRect(0, y - Math.round((gap + thick) / 2), width, thick);
      }
      onPage();
    }
    // 超過裝置上限的畫布不會報錯，只是什麼都畫不上去。
    const corner = context.getImageData(width - 1, height - 1, 1, 1).data;
    if (corner[3] !== 255) throw new Error('這個裝置畫不出這麼長的圖片，請減少每張的頁數');
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
    if (!blob) throw new Error('無法產生圖片，請減少每張的頁數或寬度');
    return blob;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/** 好幾張時加上編號，補零才會依序排列。 */
export function longImageName(fileName: string, index: number, count: number, type: 'image/jpeg' | 'image/png'): string {
  const base = fileName.replace(/\.pdf$/i, '') || 'page';
  const number = count > 1 ? `-${String(index + 1).padStart(String(count).length, '0')}` : '';
  return `${base}-long${number}.${type === 'image/jpeg' ? 'jpg' : 'png'}`;
}
