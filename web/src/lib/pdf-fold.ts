import type { Size } from './crop-box';

/** 左右兩頁，或上下兩頁。 */
export type FoldWay = 'across' | 'down';
export interface PdfFoldPlan {
  way: FoldWay;
  /** 先放左邊（上面），或先放右邊（下面）。 */
  first: 'start' | 'end';
  /** 每一頁從哪裡切開，占寬度（或高度）的比例；null 是不拆。 */
  cuts: Array<number | null>;
}

/** 切開的位置離邊緣至少這麼遠。 */
export const FOLD_EDGE = 0.1;
/** 只在中間這一段找。 */
const SEARCH = [0.3, 0.7] as const;
/** 找中縫用的解析度。 */
export const FOLD_LOOK = { type: 'image/png', dpi: 72, quality: 1 } as const;

const quantile = (values: ArrayLike<number>, share: number) => Array.from(values).sort((a, b) => a - b)[Math.floor(values.length * share)] ?? 0;
const median = (values: ArrayLike<number>) => quantile(values, 0.5);

/**
 * 找兩頁中間的縫：上下看過去沒有字，深淺幾乎不變的那一條。掃描的書中間多半有影子，切在最暗的地方；沒有影子就切在空白的正中間。
 * 回傳占寬度（或高度）的比例；看不出來時是 null。
 */
export function findFold({ data, width, height }: Pick<ImageData, 'data' | 'width' | 'height'>, way: FoldWay): number | null {
  const [length, depth] = way === 'across' ? [width, height] : [height, width];
  const [along, deep] = way === 'across' ? [4, width * 4] : [width * 4, 4];
  const rough = new Float32Array(length);
  /** 這一條的紙有多亮：取比較亮的那一端，字才不會讓它變暗。 */
  const light = new Float32Array(length);
  const levels = new Uint32Array(256);
  // 紙邊的影子與手指不算。
  const [from, to] = [Math.floor(depth * 0.06), Math.ceil(depth * 0.94) - 1];
  for (let line = 0; line < length; line++) {
    let last = -1;
    levels.fill(0);
    for (let at = from; at <= to; at++) {
      const index = line * along + at * deep;
      const level = (data[index]! * 2 + data[index + 1]! * 5 + data[index + 2]!) >> 3;
      if (last >= 0) rough[line]! += Math.abs(level - last);
      levels[level]!++;
      last = level;
    }
    rough[line]! /= to - from;
    let left = (to - from + 1) * 0.25;
    let level = 255;
    while (level > 0 && (left -= levels[level]!) > 0) level--;
    light[line] = level;
  }
  const smooth = (values: Float32Array) => values.map((_, at) => {
    const near = values.subarray(Math.max(0, at - 2), at + 3);
    return near.reduce((sum, value) => sum + value, 0) / near.length;
  });
  const [busy, tone] = [smooth(rough), smooth(light)];
  // 有字的地方有多少變化；一邊空白時也要量得到。整頁都是空白或圖片時沒有辦法比。
  const text = quantile(busy.subarray(Math.floor(length * 0.08), Math.ceil(length * 0.92)), 0.75);
  // 頁邊與中縫沒有字，剩下的變化是掃描的雜訊。
  const noise = quantile(busy, 0.04);
  if (text < noise + 1.5) return null;
  const quiet = noise + (text - noise) * 0.3;

  const [low, high] = [Math.floor(length * SEARCH[0]), Math.ceil(length * SEARCH[1]) - 1];
  let best: { from: number; to: number; score: number } | null = null;
  for (let at = low; at <= high; at++) {
    if (busy[at]! > quiet) continue;
    const start = at;
    while (at < high && busy[at + 1]! <= quiet) at++;
    const away = start > length / 2 ? start - length / 2 : at < length / 2 ? length / 2 - at : 0;
    const score = at - start + 1 - away;
    if (!best || score > best.score) best = { from: start, to: at, score };
  }
  if (!best || best.to - best.from + 1 < length * 0.008) return null;

  // 影子比旁邊的紙暗。
  let dark = best.from;
  for (let at = best.from; at <= best.to; at++) if (tone[at]! < tone[dark]!) dark = at;
  if (median(tone.subarray(best.from, best.to + 1)) - tone[dark]! > 10) return (dark + 0.5) / length;
  // 空白延伸到找的範圍外，代表有一邊沒有寫滿，正中間不準。
  if (best.from === low || best.to === high) return best.from <= length / 2 && best.to >= length / 2 ? 0.5 : null;
  return (best.from + best.to + 1) / 2 / length;
}

/** 讀出一頁的中縫；`picture` 是整頁的圖片。 */
export async function readFold(picture: Blob, way: FoldWay): Promise<number | null> {
  const bitmap = await createImageBitmap(picture);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0);
    return findFold(context.getImageData(0, 0, canvas.width, canvas.height), way);
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

/** 沒有指定時拆哪幾頁：左右拆只拆橫的，封面這類直的頁面不動；沒有橫的頁面就全部拆。 */
export function foldablePages(sizes: readonly Size[], way: FoldWay): number[] {
  const all = sizes.map((_, page) => page);
  const wanted = all.filter((page) => (way === 'across' ? sizes[page]!.width > sizes[page]!.height : sizes[page]!.height > sizes[page]!.width));
  return wanted.length ? wanted : all;
}

/** 大部分頁面的中縫在哪裡；看不出來的頁面照這個切。 */
export function usualFold(found: ReadonlyArray<number | null>): number {
  const known = found.filter((at) => at !== null);
  return known.length ? median(known) : 0.5;
}
