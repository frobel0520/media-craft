/** 比較兩張照片像不像。先縮小再比，算法是自己寫的。 */

/** 照片先縮成這麼多格見方。 */
export const SIDE = 128;
/** 顏色的差別比亮度少，放大一點才看得出來。 */
const COLOUR = 1.5;
/** 看大概的明暗與顏色時，縮成這麼多格見方。 */
const GIST = SIDE / 8;
/** 鏡頭可能動了一點，上下左右各移動兩格看看。 */
const SHIFT = 2;
const INSIDE = GIST - 2 * SHIFT;
const SHIFTS = 2 * SHIFT + 1;
const LEAST_GIST = 0.6;

export interface Look {
  width: number;
  height: number;
  /** 亮度，依序是 128、64、32 格見方。 */
  light: readonly Uint8Array[];
  /** 亮度與兩種色差，16 格見方。 */
  gist: Float32Array;
  /** 上面取出 12 × 12 格，每個位置的變化有多大。 */
  spreads: Float32Array;
  /** 正中間那 12 × 12 格，扣掉平均、長度變成 1。 */
  middle: Float32Array;
}

function halve(from: Float32Array, side: number): Float32Array {
  const half = side / 2;
  const to = new Float32Array(half * half);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) to[(y >> 1) * half + (x >> 1)]! += from[y * side + x]! / 4;
  return to;
}

/** `pixels` 是縮成 128 × 128 的 RGBA；`width`、`height` 是原本的大小。 */
export function lookAt(pixels: ArrayLike<number>, width: number, height: number): Look {
  const planes = [0, 1, 2].map(() => new Float32Array(SIDE * SIDE));
  for (let index = 0; index < SIDE * SIDE; index++) {
    const [red, green, blue] = [pixels[index * 4]!, pixels[index * 4 + 1]!, pixels[index * 4 + 2]!];
    const light = 0.299 * red + 0.587 * green + 0.114 * blue;
    planes[0]![index] = light;
    planes[1]![index] = (blue - light) * COLOUR;
    planes[2]![index] = (red - light) * COLOUR;
  }
  const half = halve(planes[0]!, SIDE);
  const light = [planes[0]!, half, halve(half, SIDE / 2)].map((level) => Uint8Array.from(level, Math.round));
  const gist = new Float32Array(GIST * GIST * 3);
  planes.forEach((plane, part) => gist.set(halve(halve(halve(plane, SIDE), SIDE / 2), SIDE / 4), part * GIST * GIST));

  const spreads = new Float32Array(SHIFTS * SHIFTS);
  for (let at = 0; at < spreads.length; at++) {
    const inside = takeInside(gist, at);
    spreads[at] = Math.max(Math.sqrt(inside.reduce((sum, value) => sum + value * value, 0)), 1);
  }
  const still = (spreads.length - 1) / 2;
  return { width, height, light, gist, spreads, middle: takeInside(gist, still).map((value) => value / spreads[still]!) };
}

const placeOf = (at: number) => Math.floor(at / SHIFTS) * GIST + (at % SHIFTS);

/** 取出其中一個位置的 12 × 12 格，每種顏色各自扣掉平均。 */
function takeInside(gist: Float32Array, at: number): Float32Array {
  const result = new Float32Array(INSIDE * INSIDE * 3);
  for (let part = 0; part < 3; part++) {
    const values = result.subarray(part * INSIDE * INSIDE, (part + 1) * INSIDE * INSIDE);
    for (let y = 0; y < INSIDE; y++) for (let x = 0; x < INSIDE; x++) values[y * INSIDE + x] = gist[part * GIST * GIST + placeOf(at) + y * GIST + x]!;
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    for (let index = 0; index < values.length; index++) values[index]! -= mean;
  }
  return result;
}

/** 大概的明暗與顏色有多一致：1 是完全一樣，0 是沒有關係。 */
function agree(a: Look, b: Look, at: number): number {
  const [gist, middle] = [a.gist, b.middle];
  let sum = 0;
  for (let part = 0, to = 0; part < 3; part++) {
    for (let y = 0, from = part * GIST * GIST + placeOf(at); y < INSIDE; y++, from += GIST) {
      for (let x = 0; x < INSIDE; x++) sum += gist[from + x]! * middle[to++]!;
    }
  }
  return sum / a.spreads[at]!;
}

/** 整體的明暗與顏色像不像。大部分的照片在這裡就排除了，不必再細看。 */
export function mayMatch(a: Look, b: Look): boolean {
  const still = agree(a, b, (SHIFTS * SHIFTS - 1) / 2);
  if (still > LEAST_GIST) return true;
  if (still < 0.2) return false;
  for (let at = 0; at < SHIFTS * SHIFTS; at++) if (agree(a, b, at) > LEAST_GIST) return true;
  return false;
}

/** 長寬比最多差這麼多，縮小時四捨五入才不會被當成不同張。 */
const SHAPE = 0.02;
/** 只重新壓縮的，最多差 6.2；截圖裡改了一個很小的數字，至少差 7.4。 */
const SAME_GAP = 6.5;
/** 改過大小的會多差一點，最多 8.7。 */
const RESIZED_GAP = 9;

/** 是不是同一張，只有大小、壓縮或格式不同。整張一起變亮變暗也算。 */
export function isSame(a: Look, b: Look): boolean {
  if (Math.abs(Math.log((a.width * b.height) / (a.height * b.width))) > SHAPE) return false;
  const most = a.width === b.width ? SAME_GAP : RESIZED_GAP;
  return largestGap(a, b, most) <= most;
}

/** 差最多的地方差多少，0 到 255；超過 `enough` 就不再找。 */
export function largestGap(a: Look, b: Look, enough = Infinity): number {
  const [one, other] = [a.light[0]!, b.light[0]!];
  let [sumA, sumB, bb, ab] = [0, 0, 0, 0];
  for (let index = 0; index < one.length; index++) {
    sumA += one[index]!;
    sumB += other[index]!;
    bb += other[index]! ** 2;
    ab += one[index]! * other[index]!;
  }
  const gain = (ab - (sumA * sumB) / one.length) / Math.max(bb - (sumB * sumB) / one.length, 1);
  const offset = (sumA - gain * sumB) / one.length;
  if (gain < 0.5 || gain > 2) return one.reduce((most, value, index) => Math.max(most, Math.abs(value - other[index]!)), 0) < 3 ? 0 : Infinity;
  const gap = (index: number) => one[index]! - gain * other[index]! - offset;
  let largest = 0;
  // 3 × 3 格平均之後再比，單獨一格的雜訊不算。
  for (let y = 1; y < SIDE - 1; y++) {
    for (let x = 1; x < SIDE - 1; x++) {
      let sum = 0;
      for (let row = -SIDE; row <= SIDE; row += SIDE) for (let step = -1; step <= 1; step++) sum += gap(y * SIDE + x + row + step);
      largest = Math.max(largest, Math.abs(sum) / 9);
      if (largest > enough) return largest;
    }
  }
  return largest;
}

/** 切成 5 × 5 塊；縮成 32 格見方時，每塊 8 格，間隔 6 格。 */
const TILES = 5;
const TILE = 8;
const STEP = 6;
/** 每塊最多找到這麼遠。 */
const REACH = 5;
/** 變化比這個小的是天空或牆壁，放在哪裡都像。 */
const LEAST_DETAIL = 25;
const LEAST_FIT = 0.75;
/** 先看分散在各處的，前面都對不上就不必再找。 */
const ORDER = Array.from({ length: TILES * TILES }, (_, index) => (index * 7 + 12) % (TILES * TILES));

/** 一塊範圍的總和與變化。 */
function measure(of: Uint8Array, side: number, left: number, top: number, size: number): [sum: number, spread: number] {
  let [sum, squares] = [0, 0];
  for (let y = top; y < top + size; y++) {
    for (let x = left; x < left + size; x++) {
      const value = of[y * side + x]!;
      sum += value;
      squares += value * value;
    }
  }
  return [sum, squares - (sum * sum) / (size * size)];
}

/** `b` 的一塊放在 `a` 移動 (dx, dy) 的地方，有多一致。 */
function fit(a: Uint8Array, b: Uint8Array, side: number, size: number, left: number, top: number, dx: number, dy: number, sum: number, spread: number): number {
  const [x, y] = [left + dx, top + dy];
  if (x < 0 || y < 0 || x + size > side || y + size > side) return -1;
  let [own, squares, both] = [0, 0, 0];
  for (let row = 0; row < size; row++) {
    for (let from = (y + row) * side + x, to = (top + row) * side + left, end = from + size; from < end; from++, to++) {
      const value = a[from]!;
      own += value;
      squares += value * value;
      both += value * b[to]!;
    }
  }
  const count = size * size;
  return (both - (own * sum) / count) / Math.max(Math.sqrt((squares - (own * own) / count) * spread), 1);
}

type Move = readonly [x: number, y: number, dx: number, dy: number];

/** `b` 的一塊在 `a` 的哪裡；找不到時回傳 null。單位是 64 格見方時的格數。 */
function findTile(a: Look, b: Look, left: number, top: number, sum: number, spread: number): Move | null {
  let [first, second] = [[0.6, 0, 0], [0.6, 0, 0]];
  for (let dy = -REACH; dy <= REACH; dy++) {
    for (let dx = -REACH; dx <= REACH; dx++) {
      const now = fit(a.light[2]!, b.light[2]!, SIDE / 4, TILE, left, top, dx, dy, sum, spread);
      if (now > first[0]!) [first, second] = [[now, dx, dy], first];
      else if (now > second[0]!) second = [now, dx, dy];
    }
  }
  const [x, y] = [left * 2, top * 2];
  const [fineSum, fineSpread] = measure(b.light[1]!, SIDE / 2, x, y, TILE * 2);
  let [best, atX, atY] = [LEAST_FIT, 0, 0];
  let found = false;
  for (const [score, cx, cy] of [first, second]) {
    if (score === 0.6) continue;
    for (let dy = cy! * 2 - 1; dy <= cy! * 2 + 1; dy++) {
      for (let dx = cx! * 2 - 1; dx <= cx! * 2 + 1; dx++) {
        const now = fit(a.light[1]!, b.light[1]!, SIDE / 2, TILE * 2, x, y, dx, dy, fineSum, fineSpread);
        if (now > best) [best, atX, atY, found] = [now, dx, dy, true];
      }
    }
  }
  return found ? [x, y, atX, atY] : null;
}

/** 鏡頭可能轉了一點或近了一點：用兩塊算出怎麼動，看最多有幾塊同意。 */
function countAgreed(moves: readonly Move[]): number {
  let most = 0;
  for (const one of moves) {
    for (const other of moves) {
      const [x, y, dx, dy] = other.map((value, index) => value - one[index]!) as unknown as Move;
      const far = x * x + y * y;
      if (!far) continue;
      const [zoom, turn] = [(x * dx + y * dy) / far, (x * dy - y * dx) / far];
      if (Math.abs(zoom) > 0.15 || Math.abs(turn) > 0.12) continue;
      let count = 0;
      for (const [atX, atY, wentX, wentY] of moves) {
        const [fromX, fromY] = [atX - one[0], atY - one[1]];
        if (Math.abs(one[2] + zoom * fromX - turn * fromY - wentX) <= 1.5 && Math.abs(one[3] + turn * fromX + zoom * fromY - wentY) <= 1.5) count++;
      }
      most = Math.max(most, count);
    }
  }
  return most;
}

const LEAST_TILES = 5;

/** 很像的程度，0 到 1：切成小塊各自找對得上的位置，方向一致的有幾成。連拍時人動了、鏡頭歪了也認得。 */
export function likeness(a: Look, b: Look): number {
  const moves: Move[] = [];
  let tiles = 0;
  for (const index of ORDER) {
    const [left, top] = [(index % TILES) * STEP, Math.floor(index / TILES) * STEP];
    const [sum, spread] = measure(b.light[2]!, SIDE / 4, left, top, TILE);
    if (spread < TILE * TILE * LEAST_DETAIL) continue;
    const move = findTile(a, b, left, top, sum, spread);
    if (move) moves.push(move);
    if (++tiles === 12 && moves.length < 2) return 0;
  }
  const agreed = countAgreed(moves);
  return agreed < LEAST_TILES ? 0 : agreed / tiles;
}

/** 不同的照片最高 0.33，連拍多半在 0.4 以上。 */
export const LEAST_LIKENESS = 0.35;
