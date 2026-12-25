import type { Box, Size } from './crop-box';

/** 四邊各多寬，以頁面顯示的方向為準。 */
export interface Margins { left: number; top: number; right: number; bottom: number }
/** 全部一樣；單數頁與雙數頁各一種，書的內側比較寬；每頁各自。 */
export type TrimScope = 'all' | 'sides' | 'each';

export const NO_MARGINS: Margins = { left: 0, top: 0, right: 0, bottom: 0 };
/** 1 公釐是幾點（1/72 吋）。 */
export const POINTS_PER_MM = 72 / 25.4;
/** 裁完至少留這麼大，單位是點。 */
export const TRIM_MIN_SIDE = 36;
/** 找白邊用的解析度，一個像素是一點，夠看出頁碼這種小字。 */
const LOOK_DPI = 72;

const SIDES = ['left', 'top', 'right', 'bottom'] as const;
const eachSide = (change: (side: (typeof SIDES)[number]) => number): Margins => ({
  left: change('left'), top: change('top'), right: change('right'), bottom: change('bottom'),
});
/** 不到半點看不出差別，視為沒有裁。 */
export const cuts = (margins: Margins) => SIDES.some((side) => margins[side] >= 0.5);

/** 和紙差多少才算內容。電子檔的紙色很均勻，可以認出很淺的底色；掃描檔有雜訊，要放寬。 */
const CLEAN_CONTRAST = 16;
const SCAN_CONTRAST = 40;
/** 紙比這個暗就不是白邊，例如深色底的簡報。 */
const LIGHT_PAPER = 160;
/** 掃描時紙沒蓋好，邊緣會有一條黑影；厚度在短邊的這個比例以內才忽略。 */
const SHADOW_DEPTH = 0.025;
/** 真的字附近還有別的筆畫，灰塵沒有：往外幾個像素內，至少要有這麼多墨點才算內容。 */
const DUST_REACH = 6;
const DUST_INK = 8;

type Pixels = Pick<ImageData, 'data' | 'width' | 'height'>;

/** 找出內容四周的空白，單位是像素。整頁空白時回傳 null。 */
export function findMargins({ data, width, height }: Pixels): Margins | null {
  const total = width * height;
  const light = new Uint8Array(total);
  const counts = new Uint32Array(256);
  for (let index = 0, at = 0; index < total; index++, at += 4) {
    counts[light[index] = (data[at] * 2 + data[at + 1] * 5 + data[at + 2]) >> 3]++;
  }
  // 最常見的亮度就是紙；掃描檔的紙色會散開，所以連同鄰近的亮度一起算。
  let paper = 0;
  let most = 0;
  for (let level = 2; level < 254; level++) {
    const near = counts[level - 2] + counts[level - 1] + counts[level] + counts[level + 1] + counts[level + 2];
    if (near >= most) [paper, most] = [level, near];
  }
  if (paper < LIGHT_PAPER) return NO_MARGINS;

  let [red, green, blue, same] = [0, 0, 0, 0];
  for (let index = 0, at = 0; index < total; index++, at += 4) {
    if (Math.abs(light[index] - paper) > 2) continue;
    red += data[at];
    green += data[at + 1];
    blue += data[at + 2];
    same++;
  }
  [red, green, blue] = [red / same, green / same, blue / same];
  const clean = Math.max(...counts) > total / 2;
  const contrast = clean ? CLEAN_CONTRAST : SCAN_CONTRAST;
  const ink = new Uint8Array(total);
  for (let index = 0, at = 0; index < total; index++, at += 4) {
    if (Math.max(Math.abs(data[at] - red), Math.abs(data[at + 1] - green), Math.abs(data[at + 2] - blue)) > contrast) ink[index] = 1;
  }
  clearShadows(ink, { data, width, height }, light);

  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!ink[y * width + x]) continue;
      if (x >= left && x <= right && y <= bottom) continue;
      let near = 0;
      for (let row = Math.max(0, y - DUST_REACH); row <= Math.min(height - 1, y + DUST_REACH); row++) {
        for (let column = Math.max(0, x - DUST_REACH); column <= Math.min(width - 1, x + DUST_REACH); column++) near += ink[row * width + column];
      }
      if (near < DUST_INK) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return right < 0 ? null : { left, top, right: width - 1 - right, bottom: height - 1 - bottom };
}

/** 去掉貼著紙邊、薄薄一條的灰黑色影子；彩色的或往裡面延伸的是內容，要留著。 */
function clearShadows(ink: Uint8Array, { data, width, height }: Pixels, light: Uint8Array) {
  const limit = Math.min(width, height) * SHADOW_DEPTH;
  const seen = new Uint8Array(ink.length);
  const group = new Int32Array(ink.length);
  const start = (from: number) => {
    if (!ink[from] || seen[from]) return;
    let [size, deepest, dark, gray] = [1, 0, 0, 0];
    group[0] = from;
    seen[from] = 1;
    for (let at = 0; at < size; at++) {
      const index = group[at];
      const [x, y] = [index % width, Math.floor(index / width)];
      deepest = Math.max(deepest, Math.min(x, y, width - 1 - x, height - 1 - y));
      const [red, green, blue] = [data[index * 4], data[index * 4 + 1], data[index * 4 + 2]];
      if (Math.max(red, green, blue) - Math.min(red, green, blue) < 30) gray++;
      if (light[index] < 128) dark++;
      for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
        for (let column = Math.max(0, x - 1); column <= Math.min(width - 1, x + 1); column++) {
          const next = row * width + column;
          if (!ink[next] || seen[next]) continue;
          seen[next] = 1;
          group[size++] = next;
        }
      }
    }
    if (deepest > limit || gray < size * 0.8 || dark < size * 0.5) return;
    for (let at = 0; at < size; at++) ink[group[at]] = 0;
  };
  for (let x = 0; x < width; x++) {
    start(x);
    start((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    start(y * width);
    start(y * width + width - 1);
  }
}

/** 找白邊時要畫成多大。 */
export const LOOK = { type: 'image/png', dpi: LOOK_DPI, quality: 1 } as const;

/** 讀出一頁的白邊，單位是點。 */
export async function readMargins(picture: Blob, scale: number): Promise<Margins | null> {
  const bitmap = await createImageBitmap(picture);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0);
    const found = findMargins(context.getImageData(0, 0, canvas.width, canvas.height));
    return found && eachSide((side) => found[side] / scale);
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

/** 一頁和哪些頁一起裁，以及自動算出來要裁多少。 */
export interface PageTrim {
  group: string;
  auto: Margins;
  /** 內容到紙邊，沒有白邊可以裁；自成一組，才不會讓其他頁也不能裁。 */
  flush: boolean;
}

/**
 * 把頁面分組。同一組裁掉的寬度一樣，取白邊最窄的那一頁，內容才不會被切到。
 * `found` 是每一頁的白邊，空白頁是 null；還沒有找過時整個是 null。不在 `chosen` 裡的頁面不裁。
 */
export function planTrims(found: ReadonlyArray<Margins | null> | null, chosen: readonly number[], scope: TrimScope, keep: number): Map<number, PageTrim> {
  const plans = new Map<number, PageTrim>();
  const narrowest = new Map<string, Margins>();
  for (const page of chosen) {
    const spare = found?.[page] && eachSide((side) => Math.max(0, found[page]![side] - keep));
    const flush = Boolean(spare) && !cuts(spare!);
    const group = flush || scope === 'each' ? `page-${page}` : scope === 'sides' ? `side-${page % 2}` : 'all';
    if (spare) {
      const now = narrowest.get(group);
      narrowest.set(group, now ? eachSide((side) => Math.min(now[side], spare[side])) : spare);
    }
    plans.set(page, { group, auto: NO_MARGINS, flush });
  }
  for (const plan of plans.values()) plan.auto = narrowest.get(plan.group) ?? NO_MARGINS;
  return plans;
}

/** 裁完留下的範圍，單位是點，左上角為原點。頁面太小時裁少一點。 */
export function trimmedBox({ width, height }: Size, { left, top, right, bottom }: Margins): Box {
  const ease = (first: number, second: number, side: number) => Math.min(1, (side - Math.min(TRIM_MIN_SIDE, side)) / (first + second || 1));
  const across = ease(left, right, width);
  const down = ease(top, bottom, height);
  return { x: left * across, y: top * down, width: width - (left + right) * across, height: height - (top + bottom) * down };
}

export const marginsOf = ({ x, y, width, height }: Box, page: Size): Margins => ({
  left: x, top: y, right: Math.max(0, page.width - x - width), bottom: Math.max(0, page.height - y - height),
});
