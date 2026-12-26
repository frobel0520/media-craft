import type { Motion } from './shake-motion';

/** 一格的時間，以及從前一格過來的動作。 */
export interface ShakeFrame {
  at: number;
  motion: Motion;
  /** 換了場景，和前一格無關。 */
  cut: boolean;
  /** 看得出畫面怎麼動。 */
  seen: boolean;
}

export const STEADY_LEVELS = [
  { id: 'light', title: '自然', desc: '只去掉抖動，裁得最少', seconds: 0.25, crop: 0.06 },
  { id: 'normal', title: '平穩', desc: '適合邊走邊拍', seconds: 0.7, crop: 0.12 },
  { id: 'strong', title: '最穩', desc: '像放在腳架上，裁得最多', seconds: 4, crop: 0.2 },
] as const;
export type SteadyLevel = (typeof STEADY_LEVELS)[number]['id'];

export interface SteadyOptions {
  /** 前後幾秒一起平均；越長越平穩。 */
  seconds: number;
  /** 最多裁掉幾成，例如 0.12。 */
  crop: number;
}

export interface SteadyPlan {
  times: readonly number[];
  /** 每一格要怎麼移回來；`zoom` 已經包含裁掉四周要放大的部分。 */
  moves: readonly Motion[];
  /** 變平穩之後，畫面每秒還移動多少。 */
  speeds: readonly Motion[];
  tall: number;
  /** 實際裁掉的比例，最多的那一個場景。 */
  crop: number;
}

const KEYS = ['x', 'y', 'angle', 'zoom'] as const;
/** 晃得太大時改用短一點的平均，一共試幾種長度。 */
const STEPS = 12;
const SHORTEST_SEC = 0.04;
/** 連續這麼久看不出怎麼動，就不猜了。 */
const LONGEST_GAP_SEC = 0.35;
/** 一格停留更久時，畫面也只多走這麼久。 */
const LATEST_SEC = 0.1;
/** 平均的長度也要慢慢變，不然會忽然跳一下。 */
const EASE_SEC = 0.6;
/** 多放大一點點，縮放時的半個像素才不會露出來。 */
const SAFETY = 1.002;

/**
 * 移回來之後要放大幾倍，四個角才不會露出空白。輸出的點 p 是原本的點 q 先轉、縮放、移動，再放大 Z 倍，
 * 所以 q = R⁻¹(p / Z − d) / s，要落在畫面裡面。`tall` 是高和寬的比。
 */
export function zoomFor({ x, y, angle, zoom }: Motion, tall: number): number {
  const [cos, sin, scale] = [Math.cos(angle), Math.sin(angle), Math.exp(zoom)];
  const [offX, offY] = [cos * x + sin * y, cos * y - sin * x];
  let least = Infinity;
  for (const [left, top] of [[0.5, tall / 2], [0.5, -tall / 2]] as const) {
    const [cornerX, cornerY] = [Math.abs(cos * left + sin * top), Math.abs(cos * top - sin * left)];
    // 對角的兩個點剛好相反，所以兩個方向都要看。
    least = Math.min(least, (0.5 * scale - Math.abs(offX)) / Math.max(cornerX, 1e-9), ((tall / 2) * scale - Math.abs(offY)) / Math.max(cornerY, 1e-9));
  }
  return least > 0 ? 1 / least : Infinity;
}

const mix = (one: Motion, two: Motion, part: number): Motion => ({
  x: one.x + (two.x - one.x) * part, y: one.y + (two.y - one.y) * part, angle: one.angle + (two.angle - one.angle) * part, zoom: one.zoom + (two.zoom - one.zoom) * part,
});

type Paths = readonly [x: Float64Array, y: Float64Array, angle: Float64Array, zoom: Float64Array];

/**
 * 前後 `seconds` 秒內以鐘形加權平均，大約每隔 `step` 秒取一格來算。
 * 頭尾沒有資料的地方，照原本的方向延伸出去，一直往同方向移動的鏡頭才不會被拉回來。
 */
function smooth(times: readonly number[], paths: Paths, seconds: number, step: number): Paths {
  const last = times.length - 1;
  const smoothed = paths.map((path) => path.slice()) as unknown as Paths;
  const length = last < 1 ? 0 : times[last]! - times[0]!;
  if (length <= 0) return smoothed;
  /** 頭尾各延伸一倍長：以最前與最後一格為中心翻過去。 */
  const extended = (values: ArrayLike<number>, index: number) => (index < 0 ? 2 * values[0]! - values[-index]!
    : index > last ? 2 * values[last]! - values[2 * last - index]! : values[index]!);
  const stride = Math.min(last, Math.max(1, Math.floor((step * last) / length)));
  const picked: number[] = [];
  for (let index = -Math.floor(last / stride) * stride; index <= 2 * last; index += stride) picked.push(index);
  const when = picked.map((index) => extended(times, index));
  const values = paths.map((path) => picked.map((index) => extended(path, index)));
  /** 每一格代表多長的時間；有些影片每格的間隔不一樣。 */
  const spans = when.map((at, index) => ((when[index + 1] ?? at) - (when[index - 1] ?? at)) / 2);
  const sums = [0, 0, 0, 0];
  let start = 0;
  for (const [index, now] of times.entries()) {
    // 前後要看得一樣遠，不然會偏向一邊。
    const reach = Math.min(3 * seconds, now - when[0]!, when.at(-1)! - now);
    while (when[start]! < now - 3 * seconds) start++;
    let total = 0;
    sums.fill(0);
    for (let at = start; at < when.length && when[at]! < now + reach; at++) {
      const away = when[at]! - now;
      if (away <= -reach) continue;
      const weight = spans[at]! * Math.exp(-0.5 * (away / seconds) ** 2) * (1 - (away / reach) ** 2) ** 2;
      total += weight;
      for (let part = 0; part < 4; part++) sums[part]! += weight * values[part]![at]!;
    }
    if (total > 0) for (let part = 0; part < 4; part++) smoothed[part]![index] = sums[part]! / total;
  }
  return smoothed;
}

/** 偶爾有幾格看不出怎麼動，用前後的動作補上，才不會忽然停一下。太久都看不出來就當作沒有動。 */
function fillGaps(frames: readonly ShakeFrame[]): Motion[] {
  const motions = frames.map(({ motion }) => motion);
  for (let index = 1; index < frames.length; index++) {
    if (frames[index]!.seen) continue;
    let next = index;
    while (next < frames.length && !frames[next]!.seen) next++;
    // 第一格沒有「從前一格過來」的動作。
    const before = index > 1 ? motions[index - 1] : undefined;
    const after = frames[next]?.motion;
    if ((before || after) && (frames[next] ?? frames.at(-1)!).at - frames[index - 1]!.at <= LONGEST_GAP_SEC) {
      for (let at = index; at < next; at++) motions[at] = mix(before ?? after!, after ?? before!, (at - index + 1) / (next - index + 1));
    }
    index = next;
  }
  return motions;
}

/** 每個值都不超過原本的，而且前後慢慢變。 */
function easeDown(times: readonly number[], values: Float64Array): Float64Array {
  const lowest = new Float64Array(values.length);
  const eased = new Float64Array(values.length);
  const around = (index: number, visit: (other: number) => void) => {
    for (let other = index; other >= 0 && times[index]! - times[other]! <= EASE_SEC; other--) visit(other);
    for (let other = index + 1; other < values.length && times[other]! - times[index]! <= EASE_SEC; other++) visit(other);
  };
  for (let index = 0; index < values.length; index++) {
    lowest[index] = Infinity;
    around(index, (other) => { lowest[index] = Math.min(lowest[index]!, values[other]!); });
  }
  for (let index = 0; index < values.length; index++) {
    let [sum, total] = [0, 0];
    around(index, (other) => {
      const weight = 1 - Math.abs(times[other]! - times[index]!) / (EASE_SEC * 1.001);
      sum += weight * lowest[other]!;
      total += weight;
    });
    eased[index] = sum / total;
  }
  return eased;
}

/** 一個場景：鏡頭走過的路減去平滑之後的路，就是每一格要移回來多少。 */
function steadyScene(frames: readonly ShakeFrame[], tall: number, { seconds, crop }: SteadyOptions): Pick<SteadyPlan, 'moves' | 'speeds'> {
  const times = frames.map(({ at }) => at);
  const motions = fillGaps(frames);
  const paths = KEYS.map((key) => {
    const path = new Float64Array(frames.length);
    for (let index = 1; index < frames.length; index++) path[index] = path[index - 1]! + motions[index]![key];
    return path;
  }) as unknown as Paths;
  /** `levels[0]` 是不動，越後面平均得越久。 */
  const levels: Motion[][] = [frames.map(() => ({ x: 0, y: 0, angle: 0, zoom: 0 }))];
  let [smoothed, before] = [paths, 0];
  for (let step = 1; step <= STEPS; step++) {
    // 從前一層繼續平均，結果和直接平均一樣，但前一層已經很平滑，不必每一格都看。
    const length = SHORTEST_SEC * (seconds / SHORTEST_SEC) ** (step / STEPS);
    const more = Math.sqrt(length ** 2 - before ** 2);
    smoothed = smooth(times, smoothed, more, Math.min(before, more) / 2);
    before = length;
    const level = smoothed;
    const away = (part: number, index: number) => level[part]![index]! - paths[part]![index]!;
    levels.push(frames.map((_, index) => ({ x: away(0, index), y: away(1, index), angle: away(2, index), zoom: away(3, index) })));
  }
  const at = (index: number, level: number): Motion => {
    const whole = Math.min(STEPS - 1, Math.floor(level));
    return mix(levels[whole]![index]!, levels[whole + 1]![index]!, level - whole);
  };
  const most = 1 / (1 - crop);
  const fits = (move: Motion) => zoomFor(move, tall) * SAFETY <= most;
  /** 最大到多少還放得下。 */
  const largest = (low: number, high: number, move: (value: number) => Motion) => {
    if (fits(move(high))) return high;
    for (let round = 0; round < 12; round++) {
      const middle = (low + high) / 2;
      if (fits(move(middle))) low = middle;
      else high = middle;
    }
    return low;
  };
  const wanted = Float64Array.from(frames, (_, index) => {
    let whole = STEPS;
    while (whole > 0 && !fits(levels[whole]![index]!)) whole--;
    return whole === STEPS ? STEPS : largest(whole, whole + 1, (level) => at(index, level));
  });
  const level = easeDown(times, wanted);
  // 平均得比較短，偶爾反而移得比較多；再保證一次不會露出空白。
  const share = easeDown(times, Float64Array.from(frames, (_, index) => largest(0, 1, (part) => mix(levels[0]![index]!, at(index, level[index]!), part))));
  const moves = frames.map((_, index) => mix(levels[0]![index]!, at(index, level[index]!), share[index]!));
  const bigger = moves.reduce((largestZoom, move) => Math.max(largestZoom, zoomFor(move, tall)), 1) * SAFETY;
  const steady = (part: number, index: number) => paths[part]![index]! + moves[index]![KEYS[part]!];
  const speeds = frames.map((_, index): Motion => {
    const from = Math.max(0, Math.min(index, frames.length - 2));
    const length = (times[from + 1] ?? 0) - times[from]!;
    const speed = (part: number) => (length > 0 ? (steady(part, from + 1) - steady(part, from)) / length : 0);
    return { x: speed(0) * bigger, y: speed(1) * bigger, angle: speed(2), zoom: speed(3) };
  });
  return { moves: moves.map(({ x, y, angle, zoom }) => ({ x: x * bigger, y: y * bigger, angle, zoom: zoom + Math.log(bigger) })), speeds };
}

/** 只留下用得到的那一段；開頭那一刻顯示的是更早一點的那一格，也要留著。 */
export function framesWithin(frames: readonly ShakeFrame[], startSec: number, endSec: number): ShakeFrame[] {
  return frames.filter(({ at }, index) => at <= endSec && (frames[index + 1]?.at ?? Infinity) > startSec);
}

/** 每個場景分開處理。畫面大小不變，放大之後裁掉四周。 */
export function planSteady(frames: readonly ShakeFrame[], tall: number, options: SteadyOptions): SteadyPlan {
  const moves: Motion[] = [];
  const speeds: Motion[] = [];
  let crop = 0;
  for (let start = 0; start < frames.length;) {
    let end = start + 1;
    while (end < frames.length && !frames[end]!.cut) end++;
    const scene = steadyScene(frames.slice(start, end), tall, options);
    // 第一格沒有移動，它的倍率就是整個場景放大的倍率。
    crop = Math.max(crop, 1 - Math.exp(-scene.moves[0]!.zoom));
    for (const move of scene.moves) moves.push(move);
    for (const speed of scene.speeds) speeds.push(speed);
    start = end;
  }
  return { times: frames.map(({ at }) => at), moves, speeds, tall, crop };
}

/**
 * 原本第 `at` 秒的那一格要怎麼移；時間差一點點時取最近的。
 * `late` 是現在比那一格晚幾秒：鏡頭正在移動時，畫面要跟著多走一點，才不會一頓一頓。
 */
export function moveAt({ times, moves, speeds, tall }: SteadyPlan, at: number, late = 0): Motion | undefined {
  let [low, high] = [0, times.length - 1];
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (times[middle]! <= at) low = middle;
    else high = middle - 1;
  }
  if (times[low + 1] !== undefined && times[low + 1]! - at < at - times[low]!) low++;
  const [move, speed] = [moves[low], speeds[low]];
  if (!late || !move || !speed) return move;
  // 不能多到露出空白。
  for (let part = Math.max(-LATEST_SEC, Math.min(LATEST_SEC, late)), round = 0; round < 6; part /= 2, round++) {
    const next = { x: move.x + speed.x * part, y: move.y + speed.y * part, angle: move.angle + speed.angle * part, zoom: move.zoom + speed.zoom * part };
    if (zoomFor(next, tall) <= 1) return next;
  }
  return move;
}
