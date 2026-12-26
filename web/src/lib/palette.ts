import type { Rgb } from './color';

export interface PaletteColor {
  rgb: Rgb;
  /** 占整張圖的比例，0–1；透明的地方不算。 */
  share: number;
}

const ROUNDS = 12;
interface PaletteLimits {
  /** 最多幾種。 */
  most: number;
  /** OKLab 距離小於這個值的兩群看起來是同一個顏色，合併。 */
  same: number;
  /** 占不到這個比例的不列，通常是邊緣的過渡色。 */
  least: number;
}
const LIMITS: PaletteLimits = { most: 8, same: 0.07, least: 0.004 };
/** 一群裡有這麼多像素是完全相同的顏色時，用那個顏色，商標與圖表的色碼才會剛好對。 */
const EXACT_SHARE = 0.15;

type Lab = [number, number, number];

const linear = Float64Array.from({ length: 256 }, (_, value) => {
  const share = value / 255;
  return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
});

/** 轉成 OKLab，距離才接近眼睛看到的差別。 */
function labOf(red: number, green: number, blue: number): Lab {
  const [r, g, b] = [linear[red], linear[green], linear[blue]];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

const distance = (a: Lab, b: Lab) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 找出主要顏色，占最多的排前面。`data` 是 RGBA，先縮小過比較快。 */
export function findPalette(data: Uint8ClampedArray, { most: mostColors, same, least }: PaletteLimits = LIMITS): PaletteColor[] {
  const counts = new Map<number, number>();
  let total = 0;
  for (let at = 0; at < data.length; at += 4) {
    if (data[at + 3] < 128) continue;
    const key = (data[at] << 16) | (data[at + 1] << 8) | data[at + 2];
    counts.set(key, (counts.get(key) ?? 0) + 1);
    total++;
  }
  if (!total) return [];
  // 相近的顏色先併在一起算，照片才不會有幾萬種。
  const bins = new Map<number, { count: number; sum: [number, number, number]; exact: Map<number, number> }>();
  for (const [key, count] of counts) {
    const [red, green, blue] = [key >> 16, (key >> 8) & 255, key & 255];
    const bin = ((red >> 3) << 10) | ((green >> 3) << 5) | (blue >> 3);
    const into = bins.get(bin) ?? { count: 0, sum: [0, 0, 0], exact: new Map() };
    into.count += count;
    into.sum[0] += red * count;
    into.sum[1] += green * count;
    into.sum[2] += blue * count;
    into.exact.set(key, count);
    bins.set(bin, into);
  }
  const points = [...bins.values()].map((bin) => {
    const [red, green, blue] = bin.sum.map((value) => Math.round(value / bin.count));
    return { ...bin, lab: labOf(red, green, blue) };
  });

  // 第一個是最多的顏色，之後每次挑「多而且離已選的都遠」的，小面積的重點色也選得到。
  let centers: Lab[] = [points.reduce((most, point) => (point.count > most.count ? point : most)).lab];
  while (centers.length < Math.min(mostColors, points.length)) {
    const next = points.reduce<{ score: number; lab: Lab | null }>((best, { count, lab }) => {
      const score = Math.sqrt(count) * Math.min(...centers.map((center) => distance(center, lab))) ** 2;
      return score > best.score ? { score, lab } : best;
    }, { score: 0, lab: null });
    if (!next.lab) break;
    centers.push(next.lab);
  }

  const assign = () => {
    const groups = centers.map(() => [] as typeof points);
    for (const point of points) {
      let nearest = 0;
      centers.forEach((center, index) => {
        if (distance(center, point.lab) < distance(centers[nearest], point.lab)) nearest = index;
      });
      groups[nearest].push(point);
    }
    return groups.filter((group) => group.length > 0);
  };
  const middle = (group: typeof points): Lab => {
    const count = group.reduce((sum, point) => sum + point.count, 0);
    return [0, 1, 2].map((axis) => group.reduce((sum, point) => sum + point.lab[axis] * point.count, 0) / count) as Lab;
  };
  for (let round = 0; round < ROUNDS; round++) centers = assign().map(middle);
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let a = 0; a < centers.length; a++) {
      for (let b = a + 1; b < centers.length; b++) {
        if (distance(centers[a], centers[b]) >= same) continue;
        centers.splice(b, 1);
        centers = assign().map(middle);
        merged = true;
        break outer;
      }
    }
  }

  return assign().map((group) => {
    const count = group.reduce((sum, point) => sum + point.count, 0);
    let [key, most] = [0, 0];
    for (const { exact } of group) for (const [each, times] of exact) if (times > most) [key, most] = [each, times];
    const rgb: Rgb = most >= count * EXACT_SHARE
      ? [key >> 16, (key >> 8) & 255, key & 255]
      : [0, 1, 2].map((axis) => Math.round(group.reduce((sum, point) => sum + point.sum[axis], 0) / count)) as unknown as Rgb;
    return { rgb, share: count / total };
  }).filter(({ share }) => share >= least).sort((a, b) => b.share - a.share);
}
