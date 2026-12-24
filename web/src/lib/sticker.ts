import type { Box, Size } from './crop-box';

/** LINE Creators Market 靜態貼圖的規格；來源見 docs/03-system-design.md 的「LINE 貼圖」。 */
export const STICKER: Size = { width: 370, height: 320 };
export const MAIN_IMAGE: Size = { width: 240, height: 240 };
export const TAB_IMAGE: Size = { width: 96, height: 74 };
export const STICKER_COUNTS = [8, 16, 24, 32, 40] as const;
export const STICKER_MAX = 40;
/** 圖案和邊緣要留 10 px。 */
export const STICKER_MARGIN = 10;
export const STICKER_TEXT_MAX = 12;

/** ZIP 裡的檔名要照規定，上傳時才對得上。 */
export const stickerName = (index: number) => `${String(index + 1).padStart(2, '0')}.png`;

/** 還差幾張才能上傳；可以上傳時是空字串。 */
export function countProblem(count: number): string {
  if ((STICKER_COUNTS as readonly number[]).includes(count)) return '';
  const next = STICKER_COUNTS.find((allowed) => allowed > count)!;
  const extra = count - (STICKER_COUNTS.filter((allowed) => allowed < count).at(-1) ?? count);
  return `LINE 一組要 ${STICKER_COUNTS.slice(0, -1).join('、')} 或 ${STICKER_MAX} 張，請再加 ${next - count} 張${extra ? `或移除 ${extra} 張` : ''}`;
}

export interface Pixels extends Size {
  data: Uint8ClampedArray;
}

type Rgb = readonly [number, number, number];

const distance = (data: Uint8ClampedArray, at: number, [red, green, blue]: Rgb) =>
  Math.hypot(data[at] - red, data[at + 1] - green, data[at + 2] - blue);

/** 圖片最外圈每個像素的位置。 */
function* rim({ width, height }: Size): Generator<number, void> {
  for (let x = 0; x < width; x++) {
    yield x;
    yield (height - 1) * width + x;
  }
  for (let y = 1; y < height - 1; y++) {
    yield y * width;
    yield y * width + width - 1;
  }
}

/** 和底色差這麼多以內都算底色，超過 `SOLID` 就完全是圖案；中間是邊緣。 */
const PLAIN = 24;
const SOLID = 96;

/** 外圈幾乎都是同一個顏色時，回傳那個顏色。圖案碰到邊緣也沒關係，只要大部分是底色。 */
export function plainColor(pixels: Pixels): Rgb | null {
  const { data } = pixels;
  const around = [...rim(pixels)];
  const middle = (channel: number) => around.map((pixel) => data[pixel * 4 + channel]).sort((a, b) => a - b)[around.length >> 1];
  const color: Rgb = [middle(0), middle(1), middle(2)];
  const same = around.filter((pixel) => distance(data, pixel * 4, color) <= PLAIN).length;
  return same / around.length > 0.85 ? color : null;
}

/** 有沒有透明的地方。只看有沒有明顯透明，壓縮造成的一點點誤差不算。 */
export function hasTransparency({ data, width, height }: Pixels): boolean {
  let clear = 0;
  for (let at = 3; at < data.length; at += 4) if (data[at] < 128) clear++;
  return clear > width * height * 0.005;
}

export type Method = 'keep' | 'plain' | 'photo';

/** 原本就透明的不動，單色底的去掉底色，其他當成照片找主體。 */
export const chooseMethod = (pixels: Pixels): Method => (hasTransparency(pixels) ? 'keep' : plainColor(pixels) ? 'plain' : 'photo');

/**
 * 從四周往內把底色變透明，直接修改 `pixels`。只清連到邊緣的部分，圖案裡面同色的地方（白色衣服、眼白）會留著。
 * 邊緣是圖案和底色混在一起的顏色，依比例算出不透明度，並把混到的底色去掉。
 */
export function removePlain(pixels: Pixels, color = plainColor(pixels)): void {
  if (!color) return;
  const { data, width, height } = pixels;
  const reached = new Uint8Array(width * height);
  const stack: number[] = [];
  const visit = (pixel: number) => {
    if (reached[pixel] || distance(data, pixel * 4, color) >= SOLID) return;
    reached[pixel] = 1;
    stack.push(pixel);
  };
  for (const pixel of rim(pixels)) visit(pixel);
  while (stack.length) {
    const pixel = stack.pop()!;
    // 邊緣的顏色只清自己，不再往內走，淺色的圖案才不會整片被清掉。
    if (distance(data, pixel * 4, color) > PLAIN) continue;
    const x = pixel % width;
    if (x > 0) visit(pixel - 1);
    if (x < width - 1) visit(pixel + 1);
    if (pixel >= width) visit(pixel - width);
    if (pixel < width * (height - 1)) visit(pixel + width);
  }
  for (let pixel = 0; pixel < reached.length; pixel++) {
    if (!reached[pixel]) continue;
    const at = pixel * 4;
    const share = Math.max(0, Math.min(1, (distance(data, at, color) - PLAIN) / (SOLID - PLAIN)));
    if (share > 0) for (let channel = 0; channel < 3; channel++) data[at + channel] = color[channel] + (data[at + channel] - color[channel]) / share;
    data[at + 3] *= share;
  }
}

/** 圖案放在貼圖裡的位置：依比例放到最大、置中，下面留給文字。 */
export function placeContent(content: Size, canvas: Size, inset: number, below = 0): Box {
  const width = canvas.width - 2 * inset;
  const height = canvas.height - 2 * inset - below;
  const scale = Math.min(width / content.width, height / content.height);
  const box = { width: content.width * scale, height: content.height * scale };
  return { ...box, x: (canvas.width - box.width) / 2, y: inset + (height - box.height) / 2 };
}
