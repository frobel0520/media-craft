import { brightenCard } from './card-light';
import type { Size } from './crop-box';
import type { Point } from './retouch';
import { isConvex, type Corners, type Pixels } from './scan-detect';

export const SCAN_MAX_FILES = 20;
export const SCAN_MAX_BYTES = 50 * 1024 * 1024;
/** A4 印成 300 dpi 的長邊。 */
export const SCAN_LONGEST = 3508;

/** 紙張的比例；自動判斷時依四個角推算。 */
export type PaperId = 'auto' | 'a4' | 'card' | 'passport';
/** 去陰影、黑白、原本的顏色；後兩種給有底色與照片的證件用，只調亮。 */
export type ScanEffect = 'clean' | 'mono' | 'none' | 'bright' | 'gray';
export type ScanLook = { paper: PaperId; effect: ScanEffect };

const A4 = Math.SQRT2;
/** 身分證、健保卡與信用卡的大小，單位是公釐。 */
const CARD = { width: 85.6, height: 53.98 };
const RATIOS: Record<Exclude<PaperId, 'auto'>, number> = { a4: A4, card: CARD.width / CARD.height, passport: 125 / 88 };
/** 手機主鏡頭的焦距約為照片長邊的 0.75 倍，角度太正、推算不出來時使用。 */
const USUAL_FOCAL = 0.75;

const minus = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** 結果要順時針轉幾次 90 度：換一個角當左上角就好，不必再處理一次像素。 */
export function turnCorners(corners: Corners, turns: number): Corners {
  return corners.map((_, index) => corners[(index - turns + 4) % 4]) as unknown as Corners;
}

/** 移動一個角；會讓四邊形凹進去或翻面時維持原狀。 */
export function moveCorner(corners: Corners, index: number, { x, y }: Point): Corners {
  const next = corners.map((corner, at) => (at === index ? { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) } : corner)) as unknown as Corners;
  return isConvex(next) ? next : corners;
}

/** 把正方形的四個角對應到四邊形的投影矩陣。 */
function projection([a, b, c, d]: readonly Point[]) {
  const across = minus(b, c);
  const down = minus(d, c);
  const rest = { x: a.x - b.x + c.x - d.x, y: a.y - b.y + c.y - d.y };
  const spread = across.x * down.y - down.x * across.y;
  const g = (rest.x * down.y - down.x * rest.y) / spread;
  const h = (across.x * rest.y - rest.x * across.y) / spread;
  return {
    xu: b.x - a.x + g * b.x, xv: d.x - a.x + h * d.x, x: a.x,
    yu: b.y - a.y + g * b.y, yv: d.y - a.y + h * d.y, y: a.y,
    u: g, v: h,
  };
}

/** 紙張實際的寬除以高。斜著拍時遠的那一邊會變短，所以不能直接量邊長，要連同鏡頭的透視一起算。 */
export function paperRatio(corners: Corners, photo: Size): number {
  const long = Math.max(photo.width, photo.height);
  const centred = corners.map(({ x, y }) => ({ x: ((x - 0.5) * photo.width) / long, y: ((y - 0.5) * photo.height) / long }));
  const { xu, xv, yu, yv, u, v } = projection(centred);
  // 紙張的兩個方向互相垂直，由此反推焦距。
  const squared = Math.abs(u * v) > 0.004 ? -(xu * xv + yu * yv) / (u * v) : 0;
  const focal = squared > 0.45 ** 2 && squared < 2.5 ** 2 ? squared : USUAL_FOCAL ** 2;
  return Math.sqrt(((xu * xu + yu * yu) / focal + u * u) / ((xv * xv + yv * yv) / focal + v * v));
}

/** 拉正後的大小：不超過照片裡的解析度，也不超過 `longest`。 */
export function flatSize(corners: Corners, photo: Size, paper: PaperId, longest: number): Size {
  const points = corners.map(({ x, y }) => ({ x: x * photo.width, y: y * photo.height }));
  const measured = paperRatio(corners, photo);
  const upright = measured < 1;
  const guessed = upright ? 1 / measured : measured;
  // 差一點點就是 A4 的，多半真的是 A4。
  const ratio = paper !== 'auto' ? RATIOS[paper] : Math.abs(guessed / A4 - 1) < 0.05 ? A4 : guessed;
  const across = Math.max(distance(points[0], points[1]), distance(points[3], points[2]));
  const down = Math.max(distance(points[0], points[3]), distance(points[1], points[2]));
  const long = Math.min(longest, Math.max(upright ? down : across, (upright ? across : down) * ratio));
  const [longSide, shortSide] = [Math.max(1, Math.round(long)), Math.max(1, Math.round(long / ratio))];
  return upright ? { width: shortSide, height: longSide } : { width: longSide, height: shortSide };
}

/** PDF 頁面的大小，單位是點（1/72 吋）：證件是實際大小，其他放進 A4。 */
export function scanPageSize({ width, height }: Size, paper: PaperId): Size {
  const [long, short] = [Math.max(width, height), Math.min(width, height)];
  const scale = paper === 'card' ? (CARD.width / 25.4) * 72 / long : Math.min(841.89 / long, 595.28 / short);
  return { width: width * scale, height: height * scale };
}

/** 把四個角圍起來的部分拉成長方形。 */
export function flatten({ data, width, height }: Pixels, corners: Corners, size: Size): Pixels {
  const output = new Uint8ClampedArray(size.width * size.height * 4);
  const map = projection(corners.map(({ x, y }) => ({ x: x * width - 0.5, y: y * height - 0.5 })));
  for (let row = 0, to = 0; row < size.height; row++) {
    const v = (row + 0.5) / size.height;
    for (let column = 0; column < size.width; column++, to += 4) {
      const u = (column + 0.5) / size.width;
      const depth = map.u * u + map.v * v + 1;
      const x = Math.min(width - 1.001, Math.max(0, (map.xu * u + map.xv * v + map.x) / depth));
      const y = Math.min(height - 1.001, Math.max(0, (map.yu * u + map.yv * v + map.y) / depth));
      const left = x | 0;
      const top = y | 0;
      const right = x - left;
      const below = y - top;
      const at = (top * width + left) * 4;
      const under = at + width * 4;
      const [a, b, c, d] = [(1 - right) * (1 - below), right * (1 - below), (1 - right) * below, right * below];
      output[to] = data[at] * a + data[at + 4] * b + data[under] * c + data[under + 4] * d;
      output[to + 1] = data[at + 1] * a + data[at + 5] * b + data[under + 1] * c + data[under + 5] * d;
      output[to + 2] = data[at + 2] * a + data[at + 6] * b + data[under + 2] * c + data[under + 6] * d;
      output[to + 3] = 255;
    }
  }
  return { data: output, ...size };
}

/** 每格的紙有多亮。 */
type Grid = { data: Float32Array; columns: number; rows: number };

/** 每格換成圓形範圍內最亮或最暗的值。 */
function spreadGrid({ data, columns, rows }: Grid, radius: number, pick: (a: number, b: number) => number): Grid {
  const round: Point[] = [];
  for (let y = -radius; y <= radius; y++) for (let x = -radius; x <= radius; x++) if (x * x + y * y <= radius * radius) round.push({ x, y });
  return {
    columns, rows,
    data: data.map((value, index) => {
      const [column, row] = [index % columns, Math.floor(index / columns)];
      for (const { x, y } of round) {
        const [u, v] = [column + x, row + y];
        if (u >= 0 && v >= 0 && u < columns && v < rows) value = pick(value, data[v * columns + u]);
      }
      return value;
    }),
  };
}

function smoothGrid({ data, columns, rows }: Grid): Grid {
  return {
    columns, rows,
    data: data.map((_, index) => {
      const [column, row] = [index % columns, Math.floor(index / columns)];
      let sum = 0;
      for (let v = -1; v <= 1; v++) {
        for (let u = -1; u <= 1; u++) sum += data[Math.min(rows - 1, Math.max(0, row + v)) * columns + Math.min(columns - 1, Math.max(0, column + u))];
      }
      return sum / 9;
    }),
  };
}

/** 估計每個地方的紙有多亮：取格子裡偏亮的值，再把文字與小色塊填平。 */
function paperLight({ data, width, height }: Pixels, cell: number, channel: number): Grid {
  const columns = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const levels = new Float32Array(columns * rows);
  const step = Math.max(1, Math.floor(cell / 12));
  const counts = new Uint16Array(256);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      counts.fill(0);
      let total = 0;
      for (let y = row * cell; y < Math.min(height, (row + 1) * cell); y += step) {
        for (let x = column * cell; x < Math.min(width, (column + 1) * cell); x += step, total++) counts[data[(y * width + x) * 4 + channel]]++;
      }
      let level = 255;
      for (let above = 0; level > 0; level--) if ((above += counts[level]) > total * 0.15) break;
      levels[row * columns + column] = level;
    }
  }
  const radius = Math.max(1, Math.round(Math.max(columns, rows) / 24));
  const filled = spreadGrid(spreadGrid({ data: levels, columns, rows }, radius, Math.max), radius, Math.min);
  // 陰影很少暗過一半；更暗的是印上去的色塊或照片，不能洗成白色。
  const usual = Float32Array.from(filled.data).sort()[Math.floor(filled.data.length * 0.9)];
  filled.data = filled.data.map((level) => Math.max(level, usual * 0.4, 1));
  return smoothGrid(filled);
}

const levels = (black: number, white: number) => Uint8ClampedArray.from({ length: 512 }, (_, value) => ((value / 255 - black) / (white - black)) * 255);
const CLEAN = levels(0.08, 0.92);
const MONO = levels(0.48, 0.84);

/** 去掉陰影與泛黃，直接修改 `page`。每個點除以附近紙張的亮度，紙就會變成均勻的白色。 */
export function cleanPage(page: Pixels, effect: ScanEffect): Pixels {
  if (effect === 'none') return page;
  if (effect === 'bright' || effect === 'gray') return brightenCard(page, effect === 'gray');
  const { data, width, height } = page;
  const cell = Math.max(4, Math.round(Math.max(width, height) / 144));
  const lights = [0, 1, 2].map((channel) => paperLight(page, cell, channel));
  const { columns, rows } = lights[0];
  const gains = lights.map(() => new Float32Array(width));
  for (let y = 0; y < height; y++) {
    const place = Math.min(rows - 1, Math.max(0, (y + 0.5) / cell - 0.5));
    const top = Math.min(rows - 1, Math.floor(place));
    const under = Math.min(rows - 1, top + 1);
    lights.forEach((light, channel) => {
      const row = Float32Array.from({ length: columns }, (_, column) =>
        light.data[top * columns + column] * (1 - place + top) + light.data[under * columns + column] * (place - top));
      for (let x = 0; x < width; x++) {
        const at = Math.min(columns - 1, Math.max(0, (x + 0.5) / cell - 0.5));
        const left = at | 0;
        gains[channel][x] = 255 / (row[left] + (row[Math.min(columns - 1, left + 1)] - row[left]) * (at - left));
      }
    });
    const [red, green, blue] = gains;
    for (let x = 0, at = y * width * 4; x < width; x++, at += 4) {
      const [r, g, b] = [data[at] * red[x], data[at + 1] * green[x], data[at + 2] * blue[x]];
      if (effect === 'mono') {
        data[at] = data[at + 1] = data[at + 2] = MONO[Math.min(511, r * 0.299 + g * 0.587 + b * 0.114) | 0];
      } else {
        data[at] = CLEAN[Math.min(511, r) | 0];
        data[at + 1] = CLEAN[Math.min(511, g) | 0];
        data[at + 2] = CLEAN[Math.min(511, b) | 0];
      }
    }
  }
  return page;
}
