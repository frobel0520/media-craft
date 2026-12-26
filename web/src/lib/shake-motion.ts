import type { Size } from './crop-box';

/** 一格到下一格，畫面整體怎麼動：先繞著中心轉、縮放，再移動。位移的單位是畫面寬度的幾分之幾。 */
export interface Motion {
  x: number;
  y: number;
  /** 弧度，順時針為正。 */
  angle: number;
  /** 放大倍率取對數，0 是沒有縮放。 */
  zoom: number;
}
export const STILL: Motion = { x: 0, y: 0, angle: 0, zoom: 0 };

/** 一層灰階畫面；每一層是上一層的一半大。 */
interface Level extends Size { data: Float32Array }
export type Pyramid = Level[];

/** 分析用的畫面長邊。再大也不會更準，只會更慢。 */
const ANALYSIS_SIDE = 480;
const LEVELS = 4;
/** 畫面分成幾格，每格挑一個最好認的點，才不會都集中在同一個東西上。 */
const CELL = 36;
/** 比對時看點的四周多遠。 */
const RADIUS = 6;
const WINDOW = (2 * RADIUS + 1) ** 2;
const ITERATIONS = 8;
/** 兩個方向的明暗變化都要夠，才知道往哪裡動。昏暗的畫面變化本來就小，改和其他格子比；再低就只剩雜訊。 */
const ENOUGH_DETAIL = 40;
const DETAIL_SHARE = 0.05;
const LEAST_DETAIL = 0.5;
/** 找到的地方和原本差太多，就是認錯了。 */
const MAX_DIFFERENCE = 14;
/** 離整體的動作這麼近（分析用的像素）才算跟著鏡頭動；其他的是走動的人與車。 */
const NEAR = 0.75;
const TRIES = 120;
const LEAST_POINTS = 8;
/** 至少要有這麼多點跟著一起動才可信。 */
const LEAST_SHARE = 0.3;
/** 看不出怎麼動，畫面又差這麼多，就是換了場景。 */
const SCENE_GAP = 12;

export function analysisSize({ width, height }: Size): Size {
  const scale = Math.min(1, ANALYSIS_SIDE / Math.max(width, height));
  return { width: Math.max(16, Math.round(width * scale)), height: Math.max(16, Math.round(height * scale)) };
}

function halve({ data, width, height }: Level): Level {
  const [across, down] = [width >> 1, height >> 1];
  const half = new Float32Array(across * down);
  for (let y = 0, to = 0; y < down; y++) {
    for (let x = 0, at = y * 2 * width; x < across; x++, at += 2, to++) half[to] = (data[at]! + data[at + 1]! + data[at + width]! + data[at + width + 1]!) / 4;
  }
  return { data: half, width: across, height: down };
}

/** RGBA 畫面換成一層比一層小的灰階。 */
export function pyramidOf(rgba: Uint8ClampedArray, { width, height }: Size): Pyramid {
  const data = new Float32Array(width * height);
  for (let at = 0, from = 0; at < data.length; at++, from += 4) data[at] = 0.299 * rgba[from]! + 0.587 * rgba[from + 1]! + 0.114 * rgba[from + 2]!;
  const levels: Pyramid = [{ data, width, height }];
  while (levels.length < LEVELS && Math.min(levels.at(-1)!.width, levels.at(-1)!.height) > 4 * RADIUS) levels.push(halve(levels.at(-1)!));
  return levels;
}

const gridOf = ({ width, height }: Size): [columns: number, rows: number] => [Math.max(3, Math.round(width / CELL)), Math.max(3, Math.round(height / CELL))];

/** 每一格裡最好認的點：四周在兩個方向都有明暗變化。 */
function pickPoints({ data, width, height }: Level): Array<[x: number, y: number, cell: number]> {
  const points: Array<{ point: [number, number, number]; detail: number }> = [];
  const margin = RADIUS + 2;
  const [columns, rows] = gridOf({ width, height });
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const [left, right] = [Math.max(margin, Math.floor((column * width) / columns)), Math.min(width - margin, Math.floor(((column + 1) * width) / columns))];
      const [top, bottom] = [Math.max(margin, Math.floor((row * height) / rows)), Math.min(height - margin, Math.floor(((row + 1) * height) / rows))];
      let best = LEAST_DETAIL;
      let point: [number, number, number] | null = null;
      for (let y = top + 1; y < bottom; y += 3) {
        for (let x = left + 1; x < right; x += 3) {
          let [xx, xy, yy] = [0, 0, 0];
          for (let j = -2; j <= 2; j += 1) {
            for (let i = -2, at = (y + j) * width + x - 2; i <= 2; i++, at++) {
              const [dx, dy] = [data[at + 1]! - data[at - 1]!, data[at + width]! - data[at - width]!];
              xx += dx * dx;
              xy += dx * dy;
              yy += dy * dy;
            }
          }
          const detail = (xx + yy - Math.sqrt((xx - yy) ** 2 + 4 * xy * xy)) / 50;
          if (detail > best) {
            best = detail;
            point = [x, y, row * columns + column];
          }
        }
      }
      if (point) points.push({ point, detail: best });
    }
  }
  const clear = points.map(({ detail }) => detail).sort((one, two) => two - one)[Math.floor(points.length / 10)] ?? 0;
  const least = Math.min(ENOUGH_DETAIL, clear * DETAIL_SHARE);
  return points.flatMap(({ point, detail }) => (detail >= least ? [point] : []));
}

const patch = new Float32Array(WINDOW);
const slopeX = new Float32Array(WINDOW);
const slopeY = new Float32Array(WINDOW);

/** 這個點在下一格的哪裡：從最小的一層開始找，越找越細。找不到是 null。 */
function follow(before: Pyramid, after: Pyramid, x: number, y: number): [number, number] | null {
  let [moveX, moveY, difference] = [0, 0, 0];
  for (let index = before.length - 1; index >= 0; index--) {
    const [from, to] = [before[index]!, after[index]!];
    const { width, height } = from;
    const scale = 1 / 2 ** index;
    // 縮小一半時，像素的中心也會移動半格。
    const [centerX, centerY] = [(x + 0.5) * scale - 0.5, (y + 0.5) * scale - 0.5];
    if (index < before.length - 1) [moveX, moveY] = [moveX * 2, moveY * 2];
    const [baseX, baseY] = [Math.round(centerX), Math.round(centerY)];
    if (baseX < RADIUS + 1 || baseY < RADIUS + 1 || baseX >= width - RADIUS - 1 || baseY >= height - RADIUS - 1) continue;
    let [xx, xy, yy, mean] = [0, 0, 0, 0];
    for (let j = -RADIUS, k = 0; j <= RADIUS; j++) {
      for (let i = -RADIUS, at = (baseY + j) * width + baseX - RADIUS; i <= RADIUS; i++, at++, k++) {
        const [dx, dy] = [(from.data[at + 1]! - from.data[at - 1]!) / 2, (from.data[at + width]! - from.data[at - width]!) / 2];
        patch[k] = from.data[at]!;
        mean += patch[k]!;
        slopeX[k] = dx;
        slopeY[k] = dy;
        xx += dx * dx;
        xy += dx * dy;
        yy += dy * dy;
      }
    }
    mean /= WINDOW;
    const area = xx * yy - xy * xy;
    if (area < 1) continue;
    for (let round = 0; round < ITERATIONS; round++) {
      const [left, top] = [baseX + moveX - RADIUS, baseY + moveY - RADIUS];
      const [wholeX, wholeY] = [Math.floor(left), Math.floor(top)];
      if (wholeX < 0 || wholeY < 0 || wholeX + 2 * RADIUS + 1 >= width || wholeY + 2 * RADIUS + 1 >= height) {
        if (index === 0) return null;
        break;
      }
      const [partX, partY] = [left - wholeX, top - wholeY];
      const [a, b, c, d] = [(1 - partX) * (1 - partY), partX * (1 - partY), (1 - partX) * partY, partX * partY];
      let [sumX, sumY, seen, slopesX, slopesY] = [0, 0, 0, 0, 0];
      difference = 0;
      for (let j = 0, k = 0; j <= 2 * RADIUS; j++) {
        for (let i = 0, at = (wholeY + j) * width + wholeX; i <= 2 * RADIUS; i++, at++, k++) {
          const value = to.data[at]! * a + to.data[at + 1]! * b + to.data[at + width]! * c + to.data[at + width + 1]! * d;
          const gap = value - patch[k]!;
          seen += value;
          difference += Math.abs(gap);
          sumX += gap * slopeX[k]!;
          sumY += gap * slopeY[k]!;
          slopesX += slopeX[k]!;
          slopesY += slopeY[k]!;
        }
      }
      // 自動曝光會讓整塊一起變亮，扣掉平均才不會誤認成移動。
      const lighter = seen / WINDOW - mean;
      sumX -= lighter * slopesX;
      sumY -= lighter * slopesY;
      difference = Math.max(0, difference / WINDOW - Math.abs(lighter));
      const [stepX, stepY] = [(yy * sumX - xy * sumY) / area, (xx * sumY - xy * sumX) / area];
      moveX -= stepX;
      moveY -= stepY;
      if (stepX * stepX + stepY * stepY < 0.0004) break;
    }
  }
  return difference > MAX_DIFFERENCE || !Number.isFinite(moveX + moveY) ? null : [x + moveX, y + moveY];
}

/** 每四個數字是一個點：原本的位置、新的位置，都從中心算起。 */
type Pairs = Float64Array;
/** x' = ax - by + tx，y' = bx + ay + ty。 */
type Fit = [a: number, b: number, tx: number, ty: number];

/** 依權重找最合的旋轉、縮放與移動。 */
function solve(pairs: Pairs, weights: Float64Array): Fit | null {
  let [total, x, y, u, v] = [0, 0, 0, 0, 0];
  for (let index = 0, at = 0; index < weights.length; index++, at += 4) {
    const weight = weights[index]!;
    total += weight;
    x += weight * pairs[at]!;
    y += weight * pairs[at + 1]!;
    u += weight * pairs[at + 2]!;
    v += weight * pairs[at + 3]!;
  }
  if (total <= 0) return null;
  [x, y, u, v] = [x / total, y / total, u / total, v / total];
  let [along, across, spread] = [0, 0, 0];
  for (let index = 0, at = 0; index < weights.length; index++, at += 4) {
    const weight = weights[index]!;
    if (!weight) continue;
    const [px, py, qx, qy] = [pairs[at]! - x, pairs[at + 1]! - y, pairs[at + 2]! - u, pairs[at + 3]! - v];
    along += weight * (px * qx + py * qy);
    across += weight * (px * qy - py * qx);
    spread += weight * (px * px + py * py);
  }
  if (spread < 1) return null;
  const [a, b] = [along / spread, across / spread];
  return [a, b, u - a * x + b * y, v - b * x - a * y];
}

const missOf = ([a, b, tx, ty]: Fit, pairs: Pairs, at: number) => Math.hypot(
  a * pairs[at]! - b * pairs[at + 1]! + tx - pairs[at + 2]!, b * pairs[at]! + a * pairs[at + 1]! + ty - pairs[at + 3]!,
);

/** 大部分的點一起怎麼動。先用兩個點猜，看哪個猜法最多點同意，再用那些點仔細算。 */
export function fitMotion(pairs: Pairs, trust: ArrayLike<number>): { fit: Fit; share: number; near: boolean[] } | null {
  const count = pairs.length / 4;
  if (count < LEAST_POINTS) return null;
  const weights = new Float64Array(count);
  const support = (fit: Fit) => {
    let sum = 0;
    for (let index = 0; index < count; index++) sum += trust[index]! * Math.max(0, 1 - (missOf(fit, pairs, index * 4) / NEAR) ** 2);
    return sum;
  };
  let best: Fit = [1, 0, 0, 0];
  let most = support(best);
  // 固定的亂數，同一部影片每次結果都一樣。
  let seed = 7;
  const random = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
  for (let round = 0; round < TRIES; round++) {
    const one = Math.floor(random() * count);
    const two = Math.floor(random() * count);
    if (Math.hypot(pairs[one * 4]! - pairs[two * 4]!, pairs[one * 4 + 1]! - pairs[two * 4 + 1]!) < 2 * CELL) continue;
    weights.fill(0);
    weights[one] = weights[two] = 1;
    const fit = solve(pairs, weights);
    if (!fit || Math.abs(Math.hypot(fit[0], fit[1]) - 1) > 0.2) continue;
    const agreed = support(fit);
    if (agreed > most) [best, most] = [fit, agreed];
  }
  for (let round = 0; round < 3; round++) {
    for (let index = 0; index < count; index++) weights[index] = trust[index]! * Math.max(0, 1 - (missOf(best, pairs, index * 4) / (1.5 * NEAR)) ** 2) ** 2;
    best = solve(pairs, weights) ?? best;
  }
  const near = weights.map((_, index) => Number(missOf(best, pairs, index * 4) < NEAR));
  const total = near.reduce((sum, _, index) => sum + trust[index]!, 0);
  return { fit: best, share: near.reduce((sum, is, index) => sum + is * trust[index]!, 0) / total, near: Array.from(near, Boolean) };
}

/** 整張畫面平均差多少；換場景時很大。 */
function pictureGap(before: Pyramid, after: Pyramid): number {
  const [one, two] = [before.at(-1)!.data, after.at(-1)!.data];
  let sum = 0;
  for (let at = 0; at < one.length; at++) sum += Math.abs(one[at]! - two[at]!);
  return sum / one.length;
}

/** 一格的四周比中間可信：人通常在中間，而且會自己動。 */
const EDGE_TRUST = 1;
const MIDDLE_TRUST = 0.5;
/** 沒有跟著鏡頭動的地方，還剩多少可信；以及多快忘記。 */
const LEAST_TRUST = 0.15;
const LEARN = 0.12;

/** 一格一格看鏡頭怎麼動。會記得哪些地方一直跟著鏡頭動，才不會一下跟著背景、一下跟著人。 */
export class ShakeWatcher {
  private before: Pyramid | null = null;
  /** 每一格子有多像背景，0 到 1。 */
  private trust = new Float64Array(0);

  /** 從前一格到這一格的動作；`cut` 是換了場景，前後不能接在一起；`seen` 是 false 時看不出怎麼動，當作沒有動。 */
  next(after: Pyramid): { motion: Motion; cut: boolean; seen: boolean } {
    const { before } = this;
    this.before = after;
    const { width, height } = after[0]!;
    if (!before) {
      this.start(after[0]!);
      return { motion: STILL, cut: false, seen: true };
    }
    const found: number[] = [];
    const cells: number[] = [];
    for (const [x, y, cell] of pickPoints(before[0]!)) {
      const to = follow(before, after, x, y);
      if (!to) continue;
      found.push(x + 0.5 - width / 2, y + 0.5 - height / 2, to[0] + 0.5 - width / 2, to[1] + 0.5 - height / 2);
      cells.push(cell);
    }
    const result = fitMotion(Float64Array.from(found), cells.map((cell) => Math.max(LEAST_TRUST, this.trust[cell]!)));
    if (!result || result.share < LEAST_SHARE) {
      const cut = pictureGap(before, after) > SCENE_GAP;
      if (cut) this.start(after[0]!);
      return { motion: STILL, cut, seen: false };
    }
    for (const [index, cell] of cells.entries()) this.trust[cell]! += (Number(result.near[index]) - this.trust[cell]!) * LEARN;
    const [a, b, x, y] = result.fit;
    return { motion: { x: x / width, y: y / width, angle: Math.atan2(b, a), zoom: Math.log(Math.hypot(a, b)) }, cut: false, seen: true };
  }

  private start(size: Size) {
    const [columns, rows] = gridOf(size);
    this.trust = Float64Array.from({ length: columns * rows }, (_, cell) => {
      const [column, row] = [cell % columns, Math.floor(cell / columns)];
      const isEdge = Math.abs((column + 0.5) / columns - 0.5) > 0.3 || (row + 0.5) / rows < 0.25;
      return isEdge ? EDGE_TRUST : MIDDLE_TRUST;
    });
  }
}
