/** 固定數量的顏色，PNG 只要記每個像素用第幾色，檔案就小很多。 */
export interface ColorTable {
  /** 每 4 個位元組是一個 RGBA 顏色。 */
  colors: Uint8Array;
  /** 每個像素換成第幾色。 */
  apply: (pixels: Uint8ClampedArray) => Uint8Array;
  /** 同上，但把每個像素的誤差分給旁邊，漸層才不會變成一圈一圈的色帶。 */
  dither: (pixels: Uint8ClampedArray, width: number) => Uint8Array;
}

/** 取樣這麼多像素就足夠知道有哪些顏色。 */
const SAMPLES = 2_000_000;
const REFINE_ROUNDS = 4;
/** 抖色時，差距在這以內的顏色直接使用；其他的把誤差的一部分分給旁邊。 */
const CLOSE = 2;
const SPREAD = 0.85;
/** 相近的顏色先歸成一類：不透明的紅綠藍各 6 位元；半透明的紅 4、綠 5、藍 4、不透明度 6 位元，柔和的陰影才分得出層次。 */
const SOLID = 1 << 18;
const BINS = SOLID + (1 << 19);
const binOf = (r: number, g: number, b: number, a: number) => (a === 255
  ? ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2)
  : SOLID + (((r >> 4) << 15) | ((g >> 3) << 10) | ((b >> 4) << 6) | (a >> 2)));
/** 完全透明的都算同一種。 */
const CLEAR = SOLID;
/** 人眼對綠色最敏感，對藍色最不敏感。 */
const WEIGHTS = [1.4, 2, 1.2, 2.2] as const;

/** 顏色乘上不透明度再比較，看不見的顏色才不會占掉名額。 */
function toPoint(r: number, g: number, b: number, a: number, out: Float32Array, at: number): void {
  const share = a / 255;
  out[at] = r * share * WEIGHTS[0];
  out[at + 1] = g * share * WEIGHTS[1];
  out[at + 2] = b * share * WEIGHTS[2];
  out[at + 3] = a * WEIGHTS[3];
}

function toColor(point: ArrayLike<number>, at: number, out: Uint8Array, to: number): void {
  const alpha = Math.round(point[at + 3]! / WEIGHTS[3]);
  for (let channel = 0; channel < 3; channel++) out[to + channel] = alpha ? Math.min(255, Math.round((point[at + channel]! / WEIGHTS[channel]! / alpha) * 255)) : 0;
  out[to + 3] = alpha;
}

/** 一張一張加入圖片，記下所有的顏色；完全透明的都算同一種。 */
export class ColorList {
  readonly #limit: number;
  readonly #found = new Map<number, number>();

  constructor(limit: number) {
    this.#limit = limit;
  }

  static #keyOf(pixels: Uint8ClampedArray, at: number): number {
    return pixels[at + 3] ? ((pixels[at]! << 24) | (pixels[at + 1]! << 16) | (pixels[at + 2]! << 8) | pixels[at + 3]!) >>> 0 : 0;
  }

  /** 超過數量上限時回傳 false，之後就不能再用。 */
  add(pixels: Uint8ClampedArray): boolean {
    let last = -1;
    for (let at = 0; at < pixels.length; at += 4) {
      const key = ColorList.#keyOf(pixels, at);
      if (key === last) continue;
      last = key;
      if (this.#found.has(key)) continue;
      if (this.#found.size === this.#limit) return false;
      this.#found.set(key, this.#found.size);
    }
    return true;
  }

  table(): ColorTable {
    const colors = new Uint8Array(this.#found.size * 4);
    for (const [key, index] of this.#found) colors.set([key >>> 24, (key >>> 16) & 255, (key >>> 8) & 255, key & 255], index * 4);
    const apply = (pixels: Uint8ClampedArray) => {
      const indexes = new Uint8Array(pixels.length / 4);
      let [last, index] = [-1, 0];
      for (let pixel = 0; pixel < indexes.length; pixel++) {
        const key = ColorList.#keyOf(pixels, pixel * 4);
        if (key !== last) [last, index] = [key, this.#found.get(key)!];
        indexes[pixel] = index;
      }
      return indexes;
    };
    return { colors, apply, dither: apply };
  }
}

/** 把第幾色換回像素。 */
export function paint({ colors }: ColorTable, indexes: Uint8Array): Uint8ClampedArray<ArrayBuffer> {
  const words = new Uint32Array(colors.slice().buffer);
  return new Uint8ClampedArray(Uint32Array.from(indexes, (index) => words[index]!).buffer);
}

/** 顏色本來就不多時完全不改；超過 `limit` 種時回傳 null。 */
export function exactColorTable(images: readonly Uint8ClampedArray[], limit: number): ColorTable | null {
  const list = new ColorList(limit);
  return images.every((pixels) => list.add(pixels)) ? list.table() : null;
}

interface Group { from: number; to: number; /** 分布最廣的方向，以及值得切開的程度。 */ axis: number; spread: number }

/** 挑出最能代表這些圖片的顏色，最多 `limit` 種。 */
export function buildColorTable(images: readonly Uint8ClampedArray[], limit: number): ColorTable {
  const exact = exactColorTable(images, limit);
  if (exact) return exact;

  const [counts, sums] = [new Uint32Array(BINS), new Float64Array(BINS * 4)];
  const total = images.reduce((sum, { length }) => sum + length / 4, 0);
  const step = Math.max(1, Math.ceil(total / SAMPLES)) * 4;
  for (const pixels of images) {
    for (let at = 0; at < pixels.length; at += step) {
      const a = pixels[at + 3]!;
      const bin = a ? binOf(pixels[at]!, pixels[at + 1]!, pixels[at + 2]!, a) : CLEAR;
      counts[bin]!++;
      if (a) for (let channel = 0; channel < 4; channel++) sums[bin * 4 + channel]! += pixels[at + channel]!;
    }
  }
  const found: number[] = [];
  for (let bin = 0; bin < BINS; bin++) if (counts[bin]) found.push(bin);
  // 大片單色（底色）一定要有自己的顏色，放在最前面，不和別人平均。
  const sampled = counts.reduce((sum, count) => sum + count, 0);
  const large = found.filter((bin) => counts[bin]! * limit > sampled).sort((a, b) => counts[b]! - counts[a]!).slice(0, limit >> 2);
  const used = [...large, ...found.filter((bin) => !large.includes(bin))];
  const points = new Float32Array(used.length * 4);
  const weights = new Float32Array(used.length);
  for (const [index, bin] of used.entries()) {
    const count = counts[bin]!;
    toPoint(sums[bin * 4]! / count, sums[bin * 4 + 1]! / count, sums[bin * 4 + 2]! / count, sums[bin * 4 + 3]! / count, points, index * 4);
    // 面積大的顏色重要，但面積小的眼睛與線條也不能消失。
    weights[index] = Math.sqrt(count);
  }

  const order = Uint32Array.from(used.keys());
  const measure = (from: number, to: number): Group => {
    const [sum, square] = [[0, 0, 0, 0], [0, 0, 0, 0]];
    let weight = 0;
    for (let at = from; at < to; at++) {
      const [point, share] = [order[at]! * 4, weights[order[at]!]!];
      weight += share;
      for (let axis = 0; axis < 4; axis++) {
        const value = points[point + axis]!;
        sum[axis]! += value * share;
        square[axis]! += value * value * share;
      }
    }
    const spreads = sum.map((value, axis) => square[axis]! - (value * value) / weight);
    const spread = to - from > 1 ? Math.max(...spreads) : 0;
    return { from, to, axis: spreads.indexOf(Math.max(...spreads)), spread };
  };
  // 每次把顏色最分散的一群切成兩半。
  const groups: Group[] = large.map((_, index) => ({ from: index, to: index + 1, axis: 0, spread: 0 }));
  if (used.length > large.length) groups.push(measure(large.length, used.length));
  while (groups.length < limit) {
    const widest = groups.reduce((best, group) => (group.spread > best.spread ? group : best));
    if (widest.spread <= 0) break;
    const { from, to, axis } = widest;
    order.subarray(from, to).sort((a, b) => points[a * 4 + axis]! - points[b * 4 + axis]!);
    let [weight, value] = [0, 0];
    for (let at = from; at < to; at++) {
      weight += weights[order[at]!]!;
      value += points[order[at]! * 4 + axis]! * weights[order[at]!]!;
    }
    const middle = value / weight;
    let cut = from + 1;
    while (cut < to - 1 && points[order[cut]! * 4 + axis]! < middle) cut++;
    groups.splice(groups.indexOf(widest), 1, measure(from, cut), measure(cut, to));
  }

  const centers = new Float32Array(groups.length * 4);
  const nearest = (point: ArrayLike<number>, at: number): number => {
    let [best, least] = [0, Infinity];
    for (let center = 0; center < centers.length; center += 4) {
      let distance = 0;
      for (let axis = 0; axis < 4; axis++) distance += (point[at + axis]! - centers[center + axis]!) ** 2;
      if (distance < least) [best, least] = [center >> 2, distance];
    }
    return best;
  };
  const belongs = new Uint16Array(used.length);
  for (const [group, { from, to }] of groups.entries()) for (let at = from; at < to; at++) belongs[order[at]!] = group;
  // 每一群的平均就是代表色；換過代表色後重新分群，再算一次平均。
  for (let round = 0; ; round++) {
    const totals = new Float64Array(groups.length * 5);
    for (let index = 0; index < used.length; index++) {
      const [group, weight] = [belongs[index]! * 5, weights[index]!];
      for (let axis = 0; axis < 4; axis++) totals[group + axis]! += points[index * 4 + axis]! * weight;
      totals[group + 4]! += weight;
    }
    for (let group = 0; group < groups.length; group++) {
      const weight = totals[group * 5 + 4]!;
      if (weight && (round === 0 || group >= large.length)) for (let axis = 0; axis < 4; axis++) centers[group * 4 + axis] = totals[group * 5 + axis]! / weight;
    }
    if (round === REFINE_ROUNDS) break;
    for (let index = 0; index < used.length; index++) belongs[index] = nearest(points, index * 4);
  }

  const colors = new Uint8Array(groups.length * 4);
  for (let group = 0; group < groups.length; group++) toColor(centers, group * 4, colors, group * 4);
  const known = new Int16Array(BINS).fill(-1);
  for (const [index, bin] of used.entries()) known[bin] = nearest(points, index * 4);
  const point = new Float32Array(4);
  const indexOf = (r: number, g: number, b: number, a: number): number => {
    const bin = a ? binOf(r, g, b, a) : CLEAR;
    if (known[bin]! < 0) {
      if (a) toPoint(r, g, b, a, point, 0);
      else point.fill(0);
      known[bin] = nearest(point, 0);
    }
    return known[bin]!;
  };
  return {
    colors,
    apply(pixels) {
      const indexes = new Uint8Array(pixels.length / 4);
      for (let at = 0; at < pixels.length; at += 4) indexes[at >> 2] = indexOf(pixels[at]!, pixels[at + 1]!, pixels[at + 2]!, pixels[at + 3]!);
      return indexes;
    },
    dither(pixels, width) {
      const indexes = new Uint8Array(pixels.length / 4);
      // 左右各多留一格，邊緣不必另外處理。
      let [errors, below] = [new Float32Array((width + 2) * 4), new Float32Array((width + 2) * 4)];
      const color = [0, 0, 0, 0];
      for (let y = 0; y * width < indexes.length; y++) {
        // 每一列換方向，誤差才不會全部往同一邊堆。
        const step = y % 2 ? -1 : 1;
        for (let count = 0, x = step > 0 ? 0 : width - 1; count < width; count++, x += step) {
          const at = (y * width + x) * 4;
          if (!pixels[at + 3]) {
            indexes[at >> 2] = indexOf(0, 0, 0, 0);
            continue;
          }
          const place = (x + 1) * 4;
          const plain = indexOf(pixels[at]!, pixels[at + 1]!, pixels[at + 2]!, pixels[at + 3]!);
          let off = 0;
          for (let channel = 0; channel < 4; channel++) off = Math.max(off, Math.abs(pixels[at + channel]! - colors[plain * 4 + channel]!));
          // 本來就很接近的顏色不加雜點，單色的地方才會乾淨。
          if (off <= CLOSE) {
            indexes[at >> 2] = plain;
            continue;
          }
          for (let channel = 0; channel < 4; channel++) color[channel] = Math.min(255, Math.max(0, pixels[at + channel]! + errors[place + channel]!));
          const index = indexOf(color[0]!, color[1]!, color[2]!, color[3]!);
          indexes[at >> 2] = index;
          for (let channel = 0; channel < 4; channel++) {
            const error = (color[channel]! - colors[index * 4 + channel]!) * SPREAD;
            errors[place + step * 4 + channel]! += (error * 7) / 16;
            below[place - step * 4 + channel]! += (error * 3) / 16;
            below[place + channel]! += (error * 5) / 16;
            below[place + step * 4 + channel]! += error / 16;
          }
        }
        [errors, below] = [below, errors.fill(0)];
      }
      return indexes;
    },
  };
}
