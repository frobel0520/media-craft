import type { Size } from './crop-box';

/** 轉正最多轉幾度；再多就該用旋轉 90 度。 */
export const MAX_ANGLE = 45;

/** 圖片轉動後，要放大幾倍才會蓋滿原本的方框，不露出空的角。 */
export function coverZoom({ width, height }: Size, angle: number): number {
  const radians = (Math.abs(angle) * Math.PI) / 180;
  return Math.cos(radians) + Math.max(width / height, height / width) * Math.sin(radians);
}

/** 轉正之後剩下的大小：比例和原圖相同，像素不放大。 */
export function straightenedSize(image: Size, angle: number): Size {
  if (!angle) return image;
  const zoom = coverZoom(image, angle);
  // 四邊各留 1 px，取樣時才不會混到圖片外面的空白。
  const side = (value: number) => Math.max(1, Math.floor(value / zoom) - 2);
  return { width: side(image.width), height: side(image.height) };
}

export const angleLabel = (angle: number) => (angle ? `向${angle > 0 ? '右' : '左'} ${Math.abs(angle)}°` : '0°');

/** 自動找角度時，圖片縮到的最長邊與找的範圍。 */
export const TILT_SIDE = 900;
const TILT_RANGE = 15;
/** 對準直線時的分數，至少要是一般角度的幾倍。 */
const TILT_CONTRAST = 1.35;
const MAX_POINTS = 24_000;

/**
 * 從水平與垂直的線條找出圖片歪了幾度，傳回要轉的角度；沒有明顯的線條時是 null。
 * 把邊緣的點沿著各個角度投影：角度對了，同一條線上的點會落在同一格。
 */
export function findTilt({ data, width, height }: ImageData): number | null {
  const light = new Float32Array(width * height);
  for (let i = 0; i < light.length; i++) {
    const at = i * 4;
    light[i] = data[at + 3] < 255 ? 255 : 0.299 * data[at] + 0.587 * data[at + 1] + 0.114 * data[at + 2];
  }
  const steps = new Uint32Array(1025);
  const slope = new Float32Array(light.length);
  const gradient = (i: number): [number, number] => {
    const [a, b, c] = [light[i - width - 1], light[i - width], light[i - width + 1]];
    const [d, e, f] = [light[i + width - 1], light[i + width], light[i + width + 1]];
    return [c + 2 * light[i + 1] + f - a - 2 * light[i - 1] - d, d + 2 * e + f - a - 2 * b - c];
  };
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const [gx, gy] = gradient(i);
      const [ax, ay] = [Math.abs(gx), Math.abs(gy)];
      // 只留接近水平或垂直的邊緣。
      if (Math.min(ax, ay) > Math.max(ax, ay) * 0.36) continue;
      slope[i] = ax + ay;
      steps[Math.min(1024, Math.round(slope[i]))]++;
    }
  }
  let limit = 1024;
  for (let count = steps[1024]; limit > 40 && count + steps[limit - 1] <= MAX_POINTS; limit--) count += steps[limit - 1];

  const rows: [number, number][] = [];
  const columns: [number, number][] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (slope[i] < limit) continue;
      const [gx, gy] = gradient(i);
      const point: [number, number] = [x - width / 2, y - height / 2];
      (Math.abs(gy) > Math.abs(gx) ? rows : columns).push(point);
    }
  }

  const reach = Math.ceil(Math.hypot(width, height) / 2) + 1;
  const bins = new Uint32Array(reach * 2);
  const crowding = (points: [number, number][], across: number, down: number) => {
    bins.fill(0);
    for (const [x, y] of points) bins[Math.floor(x * across + y * down) + reach]++;
    let sum = 0;
    for (const count of bins) sum += count * count;
    return sum;
  };
  const score = (angle: number) => {
    const [sin, cos] = [Math.sin((angle * Math.PI) / 180), Math.cos((angle * Math.PI) / 180)];
    return crowding(rows, -sin, cos) + crowding(columns, cos, sin);
  };
  const best = (from: number, to: number, step: number) => {
    let top = { angle: 0, score: -1 };
    const all: number[] = [];
    for (let k = 0; from + k * step <= to + 1e-9; k++) {
      const angle = from + k * step;
      const value = score(angle);
      all.push(value);
      if (value > top.score) top = { angle, score: value };
    }
    return { ...top, usual: all.sort((a, b) => a - b)[all.length >> 1] };
  };
  if (rows.length + columns.length < 200) return null;
  const rough = best(-TILT_RANGE, TILT_RANGE, 0.25);
  if (rough.score < rough.usual * TILT_CONTRAST || Math.abs(rough.angle) === TILT_RANGE) return null;
  const { angle } = best(rough.angle - 0.3, rough.angle + 0.3, 0.05);
  // 線條往右下斜，就要往左轉回來。
  return 0 - Math.round(angle * 10) / 10 || 0;
}
