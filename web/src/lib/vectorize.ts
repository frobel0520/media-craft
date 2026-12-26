import { hexOf, type Rgb } from './color';
import { fitCurve, type Curve } from './fit-curve';
import { findPalette } from './palette';
import type { Pixels } from './scan-detect';
import { OUTSIDE, traceOutlines } from './trace-outline';

export interface VectorOptions {
  /** 照片：先把零碎的地方併成大一點的色塊。 */
  photo: boolean;
  /** 最多幾種顏色；`null` 是黑白線稿。 */
  colors: number | null;
  /** 黑白時多暗才算黑，0 到 255；`null` 自動決定。 */
  threshold: number | null;
  /** 保留多少細節，0 到 100；愈少，小斑點愈會併進旁邊的顏色。 */
  detail: number;
  /** 曲線多平滑，0 到 100。 */
  smooth: number;
  /** 底色要不要變成透明：都留著、只去掉外圍，或整張圖裡的這個顏色都去掉。黑白時的底色是白色。 */
  backdrop: 'keep' | 'outside' | 'all';
}

/** 圖片的類型，以及各自的預設值。 */
export type VectorKind = 'logo' | 'mono' | 'photo';
export type VectorSettings = Omit<VectorOptions, 'photo' | 'colors'> & { colors: number };
export const VECTOR_DEFAULTS: Record<VectorKind, VectorSettings> = {
  logo: { colors: 16, threshold: null, detail: 75, smooth: 40, backdrop: 'keep' },
  mono: { colors: 2, threshold: null, detail: 75, smooth: 40, backdrop: 'keep' },
  photo: { colors: 30, threshold: null, detail: 60, smooth: 60, backdrop: 'keep' },
};
export const vectorOptions = (kind: VectorKind, settings: VectorSettings): VectorOptions => (
  { ...settings, photo: kind === 'photo', colors: kind === 'mono' ? null : settings.colors });

/** 看圖片像哪一種：照片的顏色很分散；掃描或拍下來的線稿沒有顏色，深淺卻不一。 */
export function guessKind(data: Uint8ClampedArray): VectorKind {
  const counts = new Uint32Array(1 << 15);
  const grays = new Uint32Array(256);
  let [total, plain] = [0, 0];
  for (let at = 0; at < data.length; at += 4) {
    const [r, g, b, alpha] = [data[at]!, data[at + 1]!, data[at + 2]!, data[at + 3]!];
    if (alpha < 128) continue;
    total++;
    counts[(r >> 3 << 10) | (g >> 3 << 5) | (b >> 3)]!++;
    grays[g]!++;
    if (Math.max(r, g, b) - Math.min(r, g, b) < 24) plain++;
  }
  const share = (list: Uint32Array, most: number) => list.sort().subarray(-most).reduce((sum, count) => sum + count, 0) / (total || 1);
  if (total && plain > total * 0.99 && share(grays, 3) < 0.3) return 'mono';
  return total && share(counts, 16) < 0.65 ? 'photo' : 'logo';
}

export interface Vector { svg: string; colors: string[]; shapes: number; points: number }

/** 透明的地方。 */
const EMPTY = 0;
/** 上下左右都和自己差不多才算平坦的顏色，不是邊緣的過渡。 */
const FLAT = 14;
/** 線條再多，瀏覽器和其他軟體就打不開了。 */
const MOST_OUTLINES = 80_000;

/** 每個像素的顏色編號；`noisy` 是 JPEG 之類，連平坦的地方都有雜點。 */
interface Labels { labels: Uint8Array; palette: (Rgb | null)[]; noisy: boolean }

/** 大津法：找出最能分開深淺兩群的亮度。 */
function autoThreshold(luma: Uint8Array): number {
  const counts = new Float64Array(256);
  for (const value of luma) counts[value]!++;
  let [all, sum] = [0, 0];
  counts.forEach((count, value) => { all += count; sum += count * value; });
  let [low, lowSum, best, first, last] = [0, 0, -1, 127, 127];
  for (let value = 0; value < 255; value++) {
    low += counts[value]!;
    lowSum += counts[value]! * value;
    if (!low || low === all) continue;
    const gap = low * (all - low) * (lowSum / low - (sum - lowSum) / (all - low)) ** 2;
    if (gap > best * (1 + 1e-9)) [best, first, last] = [gap, value, value];
    else if (gap >= best * (1 - 1e-9)) last = value;
  }
  return (first + last) / 2 + 0.5;
}

/** 相連的同色區塊太小時，併進旁邊接觸最多的顏色。 */
function dropSpeckles(labels: Uint8Array, width: number, least: number): void {
  if (least <= 1) return;
  const seen = new Uint8Array(labels.length);
  const stack = new Int32Array(labels.length);
  for (let start = 0; start < labels.length; start++) {
    if (seen[start]) continue;
    const own = labels[start]!;
    let [read, size] = [0, 1];
    stack[0] = start;
    seen[start] = 1;
    const touching = new Map<number, number>();
    while (read < size) {
      const i = stack[read++]!;
      const x = i % width;
      for (const next of [x ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (next < 0 || next >= labels.length) continue;
        if (labels[next] !== own) { if (size < least) touching.set(labels[next]!, (touching.get(labels[next]!) ?? 0) + 1); continue; }
        if (!seen[next]) { seen[next] = 1; stack[size++] = next; }
      }
    }
    if (size >= least || !touching.size) continue;
    const into = [...touching].reduce((most, each) => (each[1] > most[1] ? each : most))[0];
    for (let k = 0; k < size; k++) labels[stack[k]!] = into;
  }
}

/** 亮度、兩個色差與不透明度。 */
type Tone = readonly [number, number, number, number];
/** 亮度差得夠多的兩種顏色，色差的比重放小：JPEG 的顏色比亮度模糊，照顏色算會變成鋸齒。 */
const CHROMA = [0.2, 1] as const;
const APART = 55;
function toneOf(r: number, g: number, b: number, alpha: number, chroma: number): Tone {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  return [y * alpha, (b - y) * 0.564 * chroma * alpha, (r - y) * 0.713 * chroma * alpha, alpha * 255];
}
/** 兩種顏色怎麼混在一起：在哪個空間比，以及兩端的位置。 */
interface Blend { space: 0 | 1; from: Tone; way: Tone; base: number }
/** 每兩種顏色一個；`[p * 32 + q]`。 */
function blendsOf(palette: readonly (Rgb | null)[]): Blend[] {
  const blends: Blend[] = [];
  const tones = CHROMA.map((chroma) => palette.map((rgb): Tone => (rgb ? toneOf(...rgb, 1, chroma) : [0, 0, 0, 0])));
  for (let p = 0; p < palette.length; p++) for (let q = 0; q < palette.length; q++) {
    const space = Math.abs(tones[1]![p]![0] - tones[1]![q]![0]) > APART ? 0 : 1;
    const [from, to] = [tones[space]![p]!, tones[space]![q]!];
    const way = to.map((value, c) => value - from[c]!) as unknown as Tone;
    blends[p * 32 + q] = { space, from, way, base: way.reduce((sum, value) => sum + value * value, 0) || 1 };
  }
  return blends;
}
/** 0 是全部 `from` 的顏色，1 是全部另一種。 */
const shareOf = (tone: Tone, { from, way, base }: Blend) => (
  ((tone[0] - from[0]) * way[0] + (tone[1] - from[1]) * way[1] + (tone[2] - from[2]) * way[2] + (tone[3] - from[3]) * way[3]) / base);
const tonesAt = ({ data }: Pixels, i: number) => CHROMA.map((chroma) => toneOf(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!, data[i * 4 + 3]! / 255, chroma)) as unknown as readonly [Tone, Tone];

/** 混出來的顏色可以差多少。 */
const BLEND = 24 ** 2;
/** 另一邊的顏色不在附近時，要更像才算。 */
const FAR = 100;

/** 替每個像素選一種顏色。邊緣的過渡色只能選旁邊有的顏色，不然交界會多出一圈細線。 */
function labelColors(image: Pixels, most: number): Labels {
  const { data, width, height } = image;
  const total = width * height;
  const flat = new Uint8Array(total);
  const picked = new Uint8ClampedArray(total * 4);
  let [count, uneven] = [0, 0];
  const gap = (a: number, b: number) => Math.max(Math.abs(data[a]! - data[b]!), Math.abs(data[a + 1]! - data[b + 1]!), Math.abs(data[a + 2]! - data[b + 2]!), Math.abs(data[a + 3]! - data[b + 3]!));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const at = i * 4;
      const most = Math.max(x ? gap(at, at - 4) : 0, x < width - 1 ? gap(at, at + 4) : 0, y ? gap(at, at - width * 4) : 0, y < height - 1 ? gap(at, at + width * 4) : 0);
      if (most >= FLAT) continue;
      flat[i] = 1;
      if (most) uneven++;
      if (data[at + 3]! < 128) continue;
      picked.set(data.subarray(at, at + 4), count * 4);
      count++;
    }
  }
  // 幾乎沒有平坦的地方就是照片，用全部的像素來找顏色。
  const limits = { most, same: Math.min(0.07, 0.5 / most), least: 0.0003 };
  const source = count > total * 0.05 ? picked.subarray(0, count * 4) : data;
  const palette: (Rgb | null)[] = [null, ...findPalette(source, limits).map(({ rgb }) => rgb)];

  const nearest = (i: number) => {
    const at = i * 4;
    let [best, least] = [EMPTY, Infinity];
    if (data[at + 3]! < 128) return EMPTY;
    for (let k = 1; k < palette.length; k++) {
      const [r, g, b] = palette[k]!;
      const gap = (data[at]! - r) ** 2 * 2 + (data[at + 1]! - g) ** 2 * 4 + (data[at + 2]! - b) ** 2 * 3;
      if (gap < least) [best, least] = [k, gap];
    }
    return best;
  };
  const labels = new Uint8Array(total);
  /** 四格之內有哪些平坦的顏色，一種一個位元；JPEG 的邊緣附近有雜點，要看遠一點。 */
  const around = new Int32Array(total);
  const spread = () => {
    around.fill(0);
    for (let i = 0; i < total; i++) if (flat[i]) { labels[i] = nearest(i); around[i] = 1 << labels[i]!; }
    for (const step of [1, width]) {
      const from = around.slice();
      for (let i = 0; i < total; i++) {
        for (let shift = -4; shift <= 4; shift++) {
          const j = i + shift * step;
          if (j < 0 || j >= total || (step === 1 && Math.abs((j % width) - (i % width)) > 4)) continue;
          around[i]! |= from[j]!;
        }
      }
    }
  };
  let blends: Blend[] = [];
  /** 這個顏色是哪兩種顏色混出來的，選比較多的那種；都不像就是 -1。 */
  const mixed = (i: number) => {
    const among = around[i]!;
    if (!among) return -1;
    const own = tonesAt(image, i);
    let [best, least] = [-1, BLEND];
    for (let p = 0; p < palette.length; p++) for (let q = p + 1; q < palette.length; q++) {
      const beside = (among >> p & 1) + (among >> q & 1);
      if (!beside) continue;
      const blend = blends[p * 32 + q]!;
      const tone = own[blend.space];
      const t = Math.min(1, Math.max(0, shareOf(tone, blend)));
      let off = beside > 1 ? 0 : FAR;
      for (let c = 0; c < 4; c++) off += (blend.from[c]! + blend.way[c]! * t - tone[c]!) ** 2;
      if (off < least) [best, least] = [t < 0.5 ? p : q, off];
    }
    return best;
  };
  spread();
  blends = blendsOf(palette);
  // 細線自己沒有平坦的地方，第一次找不到它的顏色；從混不出來的像素裡再找一次。
  if (palette.length <= most && source !== data) {
    let odd = 0;
    for (let i = 0; i < total; i++) {
      if (flat[i] || data[i * 4 + 3]! < 200 || !around[i] || mixed(i) >= 0) continue;
      picked.set(data.subarray(i * 4, i * 4 + 4), odd * 4);
      odd++;
    }
    if (odd > total * 0.002) {
      const known = palette.length;
      for (const { rgb } of findPalette(picked.subarray(0, odd * 4), { ...limits, most: most + 1 - known, least: 0.05 })) palette.push(rgb);
      blends = blendsOf(palette);
      spread();
    }
  }
  if (palette.length === 1) palette.push([0, 0, 0]);
  for (let i = 0; i < total; i++) {
    if (flat[i]) continue;
    const between = mixed(i);
    labels[i] = between >= 0 ? between : nearest(i);
  }
  return { labels, palette, noisy: uneven > flat.reduce((sum, value) => sum + value, 0) * 0.2 };
}

/** 照片沒有平坦的地方：直接選最接近的顏色，再讓每個像素跟著附近最多的顏色走。 */
function labelPhoto({ data, width, height }: Pixels, most: number): Labels {
  const palette: (Rgb | null)[] = [null, ...findPalette(data, { most, same: 0.02, least: 0.0003 }).map(({ rgb }) => rgb)];
  if (palette.length === 1) palette.push([0, 0, 0]);
  let labels: Uint8Array = new Uint8Array(width * height);
  const known = new Map<number, number>();
  for (let i = 0; i < labels.length; i++) {
    const at = i * 4;
    if (data[at + 3]! < 128) continue;
    const key = (data[at]! >> 1 << 14) | (data[at + 1]! >> 1 << 7) | (data[at + 2]! >> 1);
    let best = known.get(key);
    if (best === undefined) {
      let least = Infinity;
      best = 1;
      for (let k = 1; k < palette.length; k++) {
        const [r, g, b] = palette[k]!;
        const gap = (data[at]! - r) ** 2 * 2 + (data[at + 1]! - g) ** 2 * 4 + (data[at + 2]! - b) ** 2 * 3;
        if (gap < least) [best, least] = [k, gap];
      }
      known.set(key, best);
    }
    labels[i] = best;
  }
  for (let round = 0; round < 2; round++) labels = majority(labels, width, height, palette.length);
  return { labels, palette, noisy: true };
}

/** 每個像素換成 5×5 裡最多的顏色；一樣多就不變。 */
function majority(labels: Uint8Array, width: number, height: number, kinds: number): Uint8Array {
  const next = new Uint8Array(labels.length);
  const counts = new Uint8Array(kinds);
  for (let y = 0; y < height; y++) {
    const [top, bottom] = [Math.max(0, y - 2), Math.min(height - 1, y + 2)];
    counts.fill(0);
    const column = (x: number, step: number) => { if (x >= 0 && x < width) for (let row = top; row <= bottom; row++) counts[labels[row * width + x]!]! += step; };
    for (let x = 0; x < 2; x++) column(x, 1);
    for (let x = 0; x < width; x++) {
      column(x + 2, 1);
      column(x - 3, -1);
      let best = labels[y * width + x]!;
      for (let k = 0; k < kinds; k++) if (counts[k]! > counts[best]!) best = k;
      next[y * width + x] = best;
    }
  }
  return next;
}

/** 交界在兩個像素之間的位置：看顏色混了多少。 */
function crossing(image: Pixels, labels: Uint8Array, palette: readonly (Rgb | null)[]) {
  const blends = blendsOf(palette);
  return (p: number, q: number) => {
    const blend = blends[labels[p]! * 32 + labels[q]!]!;
    const [a, b] = [shareOf(tonesAt(image, p)[blend.space], blend), shareOf(tonesAt(image, q)[blend.space], blend)];
    // 顏色和編號對不起來的地方（例如照片的雜點），用正中間。
    return a <= 0.5 && b >= 0.5 && b > a ? Math.min(0.98, Math.max(0.02, (0.5 - a) / (b - a))) : 0.5;
  };
}

/** 把座標寫成路徑。用和上一點的距離、省略不必要的 0 與空格，檔案大約小一半。 */
class PathWriter {
  text = '';
  private x = 0;
  private y = 0;
  constructor(private readonly scaleX: number, private readonly scaleY: number, private readonly digits: number) {}

  private near(x: number, y: number): [number, number] {
    const unit = 10 ** this.digits;
    return [Math.round(x * this.scaleX * unit), Math.round(y * this.scaleY * unit)];
  }
  private put(letter: string, numbers: number[]) {
    const unit = 10 ** this.digits;
    this.text += letter + numbers.map((value, i) => {
      const plain = String(value / unit).replace(/^(-?)0\./, '$1.');
      return i && !plain.startsWith('-') ? ` ${plain}` : plain;
    }).join('');
  }
  move(x: number, y: number) {
    [this.x, this.y] = this.near(x, y);
    this.put('M', [this.x, this.y]);
  }
  line(x: number, y: number) {
    const [toX, toY] = this.near(x, y);
    this.put('l', [toX - this.x, toY - this.y]);
    [this.x, this.y] = [toX, toY];
  }
  curve(points: readonly number[]) {
    const ends = [0, 2, 4].map((i) => this.near(points[i]!, points[i + 1]!));
    this.put('c', ends.flatMap(([x, y]) => [x - this.x, y - this.y]));
    [this.x, this.y] = ends[2]!;
  }
  close() { this.text += 'z'; }
}

/** 倒著走同一條線。 */
function reversed({ start, pieces }: Curve): Curve {
  const ends: [number, number][] = [start];
  for (let i = 0; i < pieces.length; i += 6) ends.push([pieces[i + 4]!, pieces[i + 5]!]);
  const back: number[] = [];
  for (let i = pieces.length - 6; i >= 0; i -= 6) back.push(pieces[i + 2]!, pieces[i + 3]!, pieces[i]!, pieces[i + 1]!, ...ends[i / 6]!);
  return { start: ends.at(-1)!, pieces: back };
}

/** 把一張圖片描成 SVG。`size` 是原圖的大小；`image` 可以是縮小過的。 */
export function vectorize(image: Pixels, size: { width: number; height: number }, options: VectorOptions): Vector {
  const { width, height, data } = image;
  let labels: Uint8Array;
  let palette: (Rgb | null)[];
  let cross: (p: number, q: number) => number;
  let noisy = false;
  if (options.colors === null) {
    const luma = new Uint8Array(width * height);
    for (let i = 0; i < luma.length; i++) {
      const alpha = data[i * 4 + 3]! / 255;
      luma[i] = (0.2126 * data[i * 4]! + 0.7152 * data[i * 4 + 1]! + 0.0722 * data[i * 4 + 2]!) * alpha + 255 * (1 - alpha);
    }
    const limit = options.threshold ?? autoThreshold(luma);
    labels = luma.map((value) => (value < limit ? 1 : 2));
    palette = [null, [0, 0, 0], [255, 255, 255]];
    cross = (p, q) => (luma[p]! < limit === luma[q]! < limit || luma[p] === luma[q] ? 0.5 : Math.min(0.98, Math.max(0.02, (limit - luma[p]!) / (luma[q]! - luma[p]!))));
  } else {
    ({ labels, palette, noisy } = options.photo ? labelPhoto(image, options.colors) : labelColors(image, options.colors));
    // 之後併掉斑點或去掉底色，交界的位置還是照原本的顏色算。
    cross = crossing(image, labels.slice(), palette);
  }
  // 最多丟掉整張圖片 0.1% 大小的斑點，最少是幾個像素。
  dropSpeckles(labels, width, Math.max(2, 2e-3 * width * height * (1 - options.detail / 100) ** 4));
  if (options.backdrop !== 'keep') {
    const back = options.colors === null ? 2 : backgroundOf(labels, width, height, palette);
    if (options.backdrop === 'outside') clearOutside(labels, width, back); else palette[back] = null;
  }

  const areas = new Float64Array(palette.length);
  for (const label of labels) areas[label]!++;
  const joins = (p: number) => areas[labels[p]!]! < areas[labels[p + 1]!]!;
  const outlines = traceOutlines(labels, width, height, cross, joins);
  if (outlines.length > MOST_OUTLINES) throw new Error('這張圖片太零碎，描出來會打不開。請把「細節」調低，或減少顏色數量');
  const hidden = (label: number) => label === OUTSIDE || !palette[label];
  // 沒有抗鋸齒的線像階梯，要放寬一點。
  const ease = 0.5 + options.smooth / 50;
  const soft = noisy ? { line: 0.35 * ease, bow: 0.13 * ease, curve: 0.28 * ease, shortest: 10, reach: 5, relax: 1 }
    : { line: 0.22 * ease, bow: 0.08 * ease, curve: 0.16 * ease, shortest: 8, reach: 4, relax: 0 };
  const hard = { line: 0.5 * ease, bow: 0.2 * ease, curve: 0.32 * ease, shortest: 12, reach: 6, relax: 3 };
  const curves = outlines.map(({ points, from, left, right }) => (hidden(left) && hidden(right) ? null : fitCurve(points, from < 0, stepped(points) ? hard : soft)));

  const [scaleX, scaleY] = [size.width / width, size.height / height];
  let [shapes, points] = [0, 0];
  const digits = Math.max(size.width, size.height) > 800 ? 1 : 2;
  const paths = palette.flatMap((rgb, label) => {
    if (!rgb || !areas[label]) return [];
    const path = new PathWriter(scaleX, scaleY, digits);
    const draw = ({ pieces }: Curve) => {
      for (let i = 0; i < pieces.length; i += 6) {
        if (Number.isNaN(pieces[i])) path.line(pieces[i + 4]!, pieces[i + 5]!); else path.curve(pieces.slice(i, i + 6));
        points++;
      }
    };
    /** 從哪個路口出發的線；每個路口每種顏色只有一條。 */
    const starts = new Map<number, { curve: Curve; to: number }>();
    outlines.forEach(({ left, right, from, to }, i) => {
      if (left !== label && right !== label) return;
      const curve = left === label ? curves[i]! : reversed(curves[i]!);
      if (from < 0) { path.move(...curve.start); draw(curve); path.close(); shapes++; } else if (left === label) starts.set(from, { curve, to }); else starts.set(to, { curve, to: from });
    });
    for (const [from, first] of starts) {
      if (!starts.has(from)) continue;
      path.move(...first.curve.start);
      shapes++;
      for (let at = from; starts.has(at);) {
        const { curve, to } = starts.get(at)!;
        starts.delete(at);
        draw(curve);
        at = to;
      }
      path.close();
    }
    return [{ rgb, area: areas[label]!, path: path.text }];
  }).sort((a, b) => b.area - a.area);

  // 相鄰的顏色中間會透出一條細縫，加一點同色的邊蓋住；只有一種顏色時不需要。
  // 邊的粗細不跟著放大，不然色塊會變胖，細線也會變粗。
  const seam = paths.length > 1;
  const body = paths.map(({ rgb, path }) => {
    const color = hexOf(rgb);
    return `<path fill="${color}"${seam ? ` stroke="${color}" vector-effect="non-scaling-stroke"` : ''} d="${path}"/>`;
  }).join('\n');
  const group = seam ? `<g stroke-width="0.6" stroke-linejoin="round" fill-rule="evenodd">\n${body}\n</g>` : body.replace('<path ', '<path fill-rule="evenodd" ');
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}" viewBox="0 0 ${size.width} ${size.height}">\n${group}\n</svg>\n`,
    colors: paths.map(({ rgb }) => hexOf(rgb)), shapes, points,
  };
}

/** 從四周連進來的底色變成透明，被別的顏色圍住的留著。 */
function clearOutside(labels: Uint8Array, width: number, back: number): void {
  const total = labels.length;
  const stack: number[] = [];
  const reach = (i: number) => {
    if (labels[i] !== back) return;
    labels[i] = EMPTY;
    stack.push(i);
  };
  if (back === EMPTY) return;
  for (let x = 0; x < width; x++) { reach(x); reach(total - width + x); }
  for (let i = 0; i < total; i += width) { reach(i); reach(i + width - 1); }
  while (stack.length) {
    const i = stack.pop()!;
    if (i % width) reach(i - 1);
    if (i % width < width - 1) reach(i + 1);
    if (i >= width) reach(i - width);
    if (i + width < total) reach(i + width);
  }
}

/** 四周最多的顏色就是底色；要占四周的一半以上。 */
function backgroundOf(labels: Uint8Array, width: number, height: number, palette: (Rgb | null)[]): number {
  const counts = new Float64Array(palette.length);
  let total = 0;
  const count = (i: number) => { counts[labels[i]!]!++; total++; };
  for (let x = 0; x < width; x++) { count(x); count((height - 1) * width + x); }
  for (let y = 0; y < height; y++) { count(y * width); count(y * width + width - 1); }
  const most = counts.indexOf(Math.max(...counts));
  return counts[most]! > total / 2 ? most : EMPTY;
}

/** 轉彎的地方多半在兩個像素的正中間，就是沒有抗鋸齒的階梯。 */
function stepped(points: Float64Array): boolean {
  let [steps, turns] = [0, 0];
  for (let i = 2; i + 3 < points.length; i += 2) {
    const [x, y] = [points[i]!, points[i + 1]!];
    if (Math.abs((x - points[i - 2]!) * (points[i + 3]! - y) - (y - points[i - 1]!) * (points[i + 2]! - x)) < 0.02) continue;
    turns++;
    if (Number.isInteger(x * 2) && Number.isInteger(y * 2)) steps++;
  }
  return steps > turns / 2;
}
