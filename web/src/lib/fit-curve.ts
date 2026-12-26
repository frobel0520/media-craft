/** 把描出來的一串點變成直線與平滑的曲線（三次貝茲曲線），轉角留住。 */

export type Point = [number, number];
/** 每 6 個數字一段：兩個控制點與終點；控制點是 NaN 時是直線。起點是上一段的終點。 */
export interface Curve { start: Point; pieces: number[] }

export interface FitOptions {
  /** 直線最多可以離開原本的點幾 px。 */
  line: number;
  /** 直線中間最多可以凸出幾 px；再多就是很大的弧。 */
  bow: number;
  /** 曲線最多可以離開幾 px。 */
  curve: number;
  /** 至少這麼長（px）才當成直線。 */
  shortest: number;
  /** 判斷方向時，前後各看幾 px。 */
  reach: number;
  /** 先抹平幾次；沒有抗鋸齒的階梯才需要。 */
  relax: number;
}

const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
const crossOf = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];
const size = (v: Point) => Math.hypot(v[0], v[1]);
const unit = (v: Point): Point => { const length = size(v) || 1; return [v[0] / length, v[1] / length]; };
const flip = (v: Point): Point => [-v[0], -v[1]];

/** 轉彎超過這個角度當成轉角。 */
const CORNER = Math.cos((46 * Math.PI) / 180);
/** 看轉角時，前後各看幾 px。 */
const ARM = 3;
/** 兩個轉角至少隔幾 px。 */
const APART = 2;
/** 轉角附近的點被削圓了，算線條時不看。 */
const BLUNT = 1.3;
/** 被削掉的地方離線條最多幾 px；再遠就是還有別的形狀。 */
const CUT = 1.1;
/** 直線再往外延伸這個比例，就要明顯彎開；不然只是大圓的一小段。 */
const BEYOND = 1 / 3;

/** 一串點，以及從頭走到每一點的距離。 */
interface Trail { points: Point[]; walked: number[] }
function trailOf(points: Point[]): Trail {
  const walked = [0];
  for (let i = 1; i < points.length; i++) walked.push(walked[i - 1]! + size(sub(points[i]!, points[i - 1]!)));
  return { points, walked };
}

/** 走到 `distance` 的位置。 */
function spotAt({ points, walked }: Trail, distance: number): Point {
  let [low, high] = [0, walked.length - 1];
  if (distance <= 0) return points[0]!;
  if (distance >= walked[high]!) return points[high]!;
  while (high - low > 1) { const middle = (low + high) >> 1; if (walked[middle]! <= distance) low = middle; else high = middle; }
  const step = walked[high]! - walked[low]!;
  const t = step ? (distance - walked[low]!) / step : 0;
  const [a, b] = [points[low]!, points[high]!];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** 找出轉角的位置；太近的只留轉最多的一個。頭尾各 `skip` 點只用來參考。 */
function findCorners(trail: Trail, skip: number, arm: number): number[] {
  const { points, walked } = trail;
  const turns = points.map((point, i) => (
    i < 1 || i > points.length - 2 ? 1
      : dot(unit(sub(point, spotAt(trail, walked[i]! - arm))), unit(sub(spotAt(trail, walked[i]! + arm), point)))));
  const apart = Math.min(APART, arm);
  const found: number[] = [];
  for (let i = skip; i < points.length - skip; i++) {
    const turn = turns[i]!;
    if (turn >= CORNER) continue;
    let best = true;
    for (let j = i - 1; best && j >= 0 && walked[i]! - walked[j]! <= apart; j--) best = turns[j]! >= turn;
    for (let j = i + 1; best && j < points.length && walked[j]! - walked[i]! <= apart; j++) best = turns[j]! > turn;
    if (best) found.push(i);
  }
  return found;
}

interface Line { origin: Point; way: Point }
/** 最接近第 `from` 到 `to` 點的直線；彎了或離太遠就回傳 null。 */
function straight({ points, walked }: Trail, from: number, to: number, { line, bow }: FitOptions): Line | null {
  const count = to - from + 1;
  let [mx, my] = [0, 0];
  for (let i = from; i <= to; i++) { mx += points[i]![0]; my += points[i]![1]; }
  mx /= count;
  my /= count;
  let [xx, xy, yy] = [0, 0, 0];
  for (let i = from; i <= to; i++) {
    const [dx, dy] = [points[i]![0] - mx, points[i]![1] - my];
    xx += dx * dx;
    xy += dx * dy;
    yy += dy * dy;
  }
  const angle = Math.atan2(2 * xy, xx - yy) / 2;
  let way: Point = [Math.cos(angle), Math.sin(angle)];
  if (dot(way, sub(points[to]!, points[from]!)) < 0) way = flip(way);
  const length = walked[to]! - walked[from]!;
  const middle = (walked[to]! + walked[from]!) / 2;
  let [top, base] = [0, 0];
  for (let i = from; i <= to; i++) {
    const off = crossOf(way, [points[i]![0] - mx, points[i]![1] - my]);
    if (Math.abs(off) > line) return null;
    const u = ((walked[i]! - middle) * 2) / (length || 1);
    const shape = u * u - 1 / 3;
    top += off * shape;
    base += shape * shape;
  }
  return base && Math.abs(top / base) > bow ? null : { origin: [mx, my], way };
}

type Run = Line & { from: number; to: number };
/** 找出一段裡夠長的直線。 */
function findRuns(trail: Trail, first: number, last: number, options: FitOptions, blunt: [boolean, boolean] = [false, false]): Run[] {
  const { walked } = trail;
  const { bow, shortest } = options;
  /** 往外延伸還是差不多直，就不是真的直線。 */
  const bends = ({ origin, way }: Line, from: number, to: number) => {
    const far = (walked[to]! - walked[from]!) * BEYOND;
    const off = (at: number) => Math.abs(crossOf(way, sub(spotAt(trail, at), origin)));
    const [before, after] = [walked[from]! - far, walked[to]! + far];
    return (from === first && blunt[0] || before < walked[0]! || off(before) > bow * 5) && (to === last && blunt[1] || after > walked.at(-1)! || off(after) > bow * 5);
  };
  const runs: Run[] = [];
  let i = first;
  while (i < last && walked[last]! - walked[i]! >= shortest) {
    let to = i + 1;
    while (to < last && walked[to]! - walked[i]! < shortest) to++;
    let good = straight(trail, i, to, options);
    if (!good) { i++; continue; }
    // 每次加倍看能到多遠，再折半找出準確的位置。階梯狀的線要夠長才看得出是直的，中間不成立也繼續試。
    let bad = last + 1;
    for (let step = to - i, next = to; next < last && step < (last - i) * 2; step *= 2) {
      next = Math.min(last, i + step * 2);
      const longer = straight(trail, i, next, options);
      if (longer) [good, to, bad] = [longer, next, last + 1]; else bad = Math.min(bad, next);
    }
    while (bad - to > 1 && bad <= last) {
      const next = (to + bad) >> 1;
      const longer = straight(trail, i, next, options);
      if (longer) [good, to] = [longer, next]; else bad = next;
    }
    if (!bends(good, i, to)) { i += Math.max(1, (to - i) >> 2); continue; }
    // 兩端常常多吃到一點彎的地方：只看中間求出直線，再往內縮到真的貼著它。
    const spare = Math.floor((to - i) * 0.15);
    const core = straight(trail, i + spare, to - spare, options) ?? good;
    let [from, end] = [i, to];
    const off = (at: number) => Math.abs(crossOf(core.way, sub(trail.points[at]!, core.origin)));
    while (!(from === first && blunt[0]) && from < i + spare && off(from) > bow) from++;
    while (!(end === last && blunt[1]) && end > to - spare && off(end) > bow) end--;
    // 抹平過的線，彎的地方會往直線裡多吃一點。
    const inset = Math.min(spare, options.relax * 2);
    if (!(from === first && blunt[0])) from = Math.max(from, i + inset);
    if (!(end === last && blunt[1])) end = Math.min(end, to - inset);
    runs.push({ ...core, from, to: end });
    i = to;
  }
  return runs;
}

/** 用附近的點求出第 `i` 點較準的位置與方向。 */
function smoothAt({ points, walked }: Trail, i: number, first: number, last: number, reach: number): { spot: Point; way: Point } {
  let [a, b] = [i, i];
  while (a > first && walked[i]! - walked[a - 1]! <= reach) a--;
  while (b < last && walked[b + 1]! - walked[i]! <= reach) b++;
  if (b - a < 3) { a = Math.max(first, Math.min(a, i - 1)); b = Math.min(last, Math.max(b, i + 1)); }
  const [near, far] = [points[a]!, points[b]!];
  const simple = { spot: points[i]!, way: unit(sub(far, near)) };
  if (b - a < 4) return simple;
  // 位置對距離的二次式：0 次項是位置，1 次項是方向。
  const m = [0, 0, 0, 0, 0];
  const r = [[0, 0, 0], [0, 0, 0]];
  for (let k = a; k <= b; k++) {
    const s = walked[k]! - walked[i]!;
    let power = 1;
    for (let n = 0; n < 5; n++) {
      m[n]! += power;
      if (n < 3) { r[0]![n]! += points[k]![0] * power; r[1]![n]! += points[k]![1] * power; }
      power *= s;
    }
  }
  const [m0, m1, m2, m3, m4] = m as [number, number, number, number, number];
  const whole = m0 * (m2 * m4 - m3 * m3) - m1 * (m1 * m4 - m2 * m3) + m2 * (m1 * m3 - m2 * m2);
  if (Math.abs(whole) < 1e-6) return simple;
  const solve = ([v0, v1, v2]: number[]): Point => [
    (v0! * (m2 * m4 - m3 * m3) - m1 * (v1! * m4 - m3 * v2!) + m2 * (v1! * m3 - m2 * v2!)) / whole,
    (m0 * (v1! * m4 - m3 * v2!) - v0! * (m1 * m4 - m2 * m3) + m2 * (m1 * v2! - v1! * m2)) / whole,
  ];
  const [[x, dx], [y, dy]] = [solve(r[0]!), solve(r[1]!)];
  return Math.hypot(dx, dy) > 0.2 ? { spot: [x, y], way: unit([dx, dy]) } : simple;
}

const bezier = ([p0, p1, p2, p3]: readonly Point[], t: number): Point => {
  const s = 1 - t;
  const [a, b, c, d] = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
  return [a * p0![0] + b * p1![0] + c * p2![0] + d * p3![0], a * p0![1] + b * p1![1] + c * p2![1] + d * p3![1]];
};

/** 端點與方向固定，用最小平方法求兩個控制點離端點多遠。 */
function bestCurve(points: readonly Point[], times: readonly number[], a: Point, d: Point, out: Point, back: Point): Point[] {
  let [m00, m01, m11, x0, x1] = [0, 0, 0, 0, 0];
  points.forEach((point, i) => {
    const t = times[i]!;
    const s = 1 - t;
    const [b0, b1, b2, b3] = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
    const rest: Point = [point[0] - a[0] * (b0 + b1) - d[0] * (b2 + b3), point[1] - a[1] * (b0 + b1) - d[1] * (b2 + b3)];
    m00 += b1 * b1;
    m01 += dot(out, back) * b1 * b2;
    m11 += b2 * b2;
    x0 += dot(out, rest) * b1;
    x1 += dot(back, rest) * b2;
  });
  const base = m00 * m11 - m01 * m01;
  const chord = size(sub(d, a));
  let [l, r] = base > 1e-9 ? [(x0 * m11 - x1 * m01) / base, (m00 * x1 - m01 * x0) / base] : [0, 0];
  if (!(l > chord * 0.02 && r > chord * 0.02 && l < chord * 3 && r < chord * 3)) l = r = chord / 3;
  return [a, [a[0] + out[0] * l, a[1] + out[1] * l], [d[0] + back[0] * r, d[1] + back[1] * r], d];
}

/** 牛頓法讓每一點對到曲線上最近的位置。 */
function closer(curve: readonly Point[], point: Point, t: number): number {
  const [p0, p1, p2, p3] = curve as [Point, Point, Point, Point];
  const s = 1 - t;
  const gap = sub(bezier(curve, t), point);
  const [e0, e1, e2] = [sub(p1, p0), sub(p2, p1), sub(p3, p2)];
  const slope = [0, 1].map((k) => 3 * (s * s * e0[k]! + 2 * s * t * e1[k]! + t * t * e2[k]!)) as Point;
  const bend = [0, 1].map((k) => 6 * (s * (e1[k]! - e0[k]!) + t * (e2[k]! - e1[k]!))) as Point;
  const base = dot(slope, slope) + dot(gap, bend);
  return base > 1e-9 ? Math.min(1, Math.max(0, t - dot(gap, slope) / base)) : t;
}

interface End { spot: Point; way: Point }
/** 從 `from` 到 `to` 用曲線接起來；一條不夠準就從差最多的地方分成兩條。`way` 都朝前進的方向。 */
function addCurves(trail: Trail, from: number, to: number, begin: End, end: End, options: FitOptions, pieces: number[]): void {
  const points = trail.points.slice(from + 1, to);
  const push = (curve: readonly Point[]) => { for (const [x, y] of curve.slice(1)) pieces.push(x, y); };
  const length = trail.walked[to]! - trail.walked[from]!;
  let times = points.map((_, i) => (trail.walked[from + 1 + i]! - trail.walked[from]!) / length);
  let split = -1;
  for (let round = 0; round < 6; round++) {
    const curve = bestCurve(points, times, begin.spot, end.spot, begin.way, flip(end.way));
    let worst = 0;
    points.forEach((point, i) => {
      const gap = size(sub(bezier(curve, times[i]!), point));
      if (gap > worst) [worst, split] = [gap, from + 1 + i];
    });
    if (worst <= options.curve || points.length < 3) { push(curve); return; }
    if (worst > options.curve * 8) break;
    times = times.map((t, i) => closer(curve, points[i]!, t));
  }
  split = Math.min(to - 1, Math.max(from + 1, split));
  const middle = smoothAt(trail, split, from, to, options.reach);
  addCurves(trail, from, split, begin, middle, options, pieces);
  addCurves(trail, split, to, middle, end, options, pieces);
}

const meet = (a: Line, b: Line): Point | null => {
  const across = crossOf(a.way, b.way);
  if (Math.abs(across) < 0.15) return null;
  const t = crossOf(sub(b.origin, a.origin), b.way) / across;
  return [a.origin[0] + a.way[0] * t, a.origin[1] + a.way[1] * t];
};
const onto = ({ origin, way }: Line, point: Point): Point => {
  const t = dot(sub(point, origin), way);
  return [origin[0] + way[0] * t, origin[1] + way[1] * t];
};

/** 把階梯抹平：每點和前後平均，轉角不動。 */
function relaxed(points: Point[], keep: ReadonlySet<number>, rounds: number): Point[] {
  let now = points;
  for (let round = 0; round < rounds; round++) {
    now = now.map((point, i) => {
      if (!i || i === now.length - 1 || keep.has(i)) return point;
      const [a, b] = [now[i - 1]!, now[i + 1]!];
      return [(a[0] + 2 * point[0] + b[0]) / 4, (a[1] + 2 * point[1] + b[1]) / 4];
    });
  }
  return now;
}

/** 兩個轉角之間的一段：裡面有哪些直線。 */
interface Section { from: number; to: number; runs: Run[] }

function sectionOf(trail: Trail, from: number, to: number, blunt: [boolean, boolean], options: FitOptions): Section {
  const { walked } = trail;
  const length = walked[to]! - walked[from]!;
  let [first, last] = [from, to];
  let whole: Line | null = null;
  for (const cut of [BLUNT, BLUNT * 2]) {
    if (whole || (cut > BLUNT && length < cut * 6)) break;
    while (blunt[0] && first < to - 1 && walked[first]! - walked[from]! < cut) first++;
    while (blunt[1] && last > first + 1 && walked[to]! - walked[last]! < cut) last--;
    if (last - first > 1 || length < options.shortest) whole = straight(trail, first, last, options);
    for (let i = from; whole && i <= to; i++) if (Math.abs(crossOf(whole.way, sub(trail.points[i]!, whole.origin))) > CUT + options.line) whole = null;
  }
  // 兩個轉角之間整段都直，再短也是直線。
  const runs = whole ? [{ ...whole, from, to }] : findRuns(trail, first, last, options, blunt);
  // 靠近轉角的直線一路畫到轉角。
  if (runs.length && blunt[0] && walked[runs[0]!.from]! - walked[from]! < BLUNT * 2) runs[0]!.from = from;
  if (runs.length && blunt[1] && walked[to]! - walked[runs.at(-1)!.to]! < BLUNT * 2) runs.at(-1)!.to = to;
  return { from, to, runs };
}

/** 一段畫成線條；`begin`、`end` 是兩端最後決定的位置。 */
function drawSection(trail: Trail, { from, to, runs }: Section, begin: Point, end: Point, options: FitOptions, pieces: number[]): void {
  const joint = (run: Run, i: number) => (i === from ? begin : i === to ? end : onto(run, trail.points[i]!));
  let [at, here]: [number, End | null] = [from, null];
  const curveTo = (next: number, target: End) => {
    if (next <= at) return;
    const start = here ?? { spot: begin, way: smoothAt(trail, at, from, to, options.reach).way };
    addCurves(trail, at, next, start, target, options, pieces);
  };
  for (const run of runs) {
    curveTo(run.from, { spot: joint(run, run.from), way: run.way });
    pieces.push(NaN, NaN, NaN, NaN, ...joint(run, run.to));
    [at, here] = [run.to, { spot: joint(run, run.to), way: run.way }];
  }
  curveTo(to, { spot: end, way: smoothAt(trail, to, from, to, options.reach).way });
}

export function fitCurve(flat: Float64Array, closed: boolean, options: FitOptions): Curve {
  const points = Array.from({ length: flat.length / 2 }, (_, i) => [flat[i * 2]!, flat[i * 2 + 1]!] as Point);
  const pieces: number[] = [];
  if (!closed) {
    const plain = trailOf(points);
    const arm = Math.min(ARM, plain.walked.at(-1)! / 4);
    const stops = [0, ...(arm < 0.8 ? [] : findCorners(plain, 1, arm)), points.length - 1];
    const trail = options.relax ? trailOf(relaxed(points, new Set(stops), options.relax)) : plain;
    const sections = stops.slice(1).map((to, i) => sectionOf(trail, stops[i]!, to, [i > 0, i < stops.length - 2], options));
    const tips = tipsOf(trail, sections, false);
    sections.forEach((section, i) => drawSection(trail, section, tips[i]!, tips[i + 1]!, options, pieces));
    return { start: tips[0]!, pieces };
  }
  // 繞一圈的先頭尾各多接一段，再從一個轉角開始走一圈。
  const count = points.length;
  const lap = Math.min(count, 24);
  const around = (each: readonly Point[]) => trailOf([...each.slice(-lap), ...each, ...each.slice(0, lap)]);
  let round = around(points);
  const total = round.walked[lap + count]! - round.walked[lap]!;
  const arm = Math.min(ARM, total / 10);
  const corners = arm < 0.8 ? [] : findCorners(round, lap, arm).filter((i) => i < lap + count).map((i) => i - lap);
  if (options.relax) {
    const kept = new Set(corners.flatMap((i) => [i + lap, i + lap + count, i + lap - count]));
    points.splice(0, count, ...relaxed(round.points, kept, options.relax).slice(lap, lap + count));
    round = around(points);
  }
  const turned = (from: number) => [...points.slice(from), ...points.slice(0, from + 1)];
  if (corners.length) {
    const first = corners[0]!;
    const trail = trailOf(turned(first));
    const stops = [...corners.map((i) => i - first), count];
    const sections = stops.slice(1).map((to, i) => sectionOf(trail, stops[i]!, to, [true, true], options));
    const tips = tipsOf(trail, sections, true);
    sections.forEach((section, i) => drawSection(trail, section, tips[i]!, tips[i + 1]!, options, pieces));
    return { start: tips[0]!, pieces };
  }
  // 沒有轉角：有直線就從直線的中間開始，頭尾的方向才會一樣；沒有就從最上面開始，分成四段。
  const run = findRuns(round, 0, round.points.length - 1, options).sort((a, b) => round.walked[b.to]! - round.walked[b.from]! - round.walked[a.to]! + round.walked[a.from]!)[0];
  if (run) {
    const first = (((Math.round((run.from + run.to) / 2) - lap) % count) + count) % count;
    const spot = onto(run, points[first]!);
    const trail = trailOf(turned(first));
    const runs = findRuns(trail, 0, count, options, [true, true]);
    const [head, tail] = [runs[0], runs.at(-1)];
    // 起點就在這條直線上，頭尾兩段都沿著它。
    if (head?.from === 0) runs[0] = { ...run, from: 0, to: head.to };
    if (tail?.to === count) runs[runs.length - 1] = { ...run, from: tail === head ? 0 : tail.from, to: count };
    drawSection(trail, { from: 0, to: count, runs }, spot, spot, options, pieces);
    return { start: spot, pieces };
  }
  const top = points.reduce((best, point, i) => (point[1] < points[best]![1] ? i : best), 0);
  const ring = turned(top);
  const more = trailOf([...ring.slice(count - lap, count), ...ring, ...ring.slice(1, lap + 1)]);
  const whole = more.walked[lap + count]! - more.walked[lap]!;
  const stops = [0, 1, 2, 3].map((part) => { let i = lap; while (more.walked[i]! - more.walked[lap]! < (whole * part) / 4) i++; return i; });
  const ends = stops.map((i) => smoothAt(more, i, 0, more.points.length - 1, options.reach));
  stops.forEach((from, i) => {
    const to = stops[i + 1] ?? lap + count;
    if (to > from) addCurves(more, from, to, ends[i]!, ends[(i + 1) % 4]!, options, pieces);
  });
  return { start: ends[0]!.spot, pieces };
}

/** 轉角的位置：兩邊都是直線就用交點，才會尖。 */
function tipsOf({ points }: Trail, sections: Section[], closed: boolean): Point[] {
  const tips = [sections[0]!.from, ...sections.map(({ to }) => to)].map((i) => points[i]!);
  const inner = closed ? sections.map((_, i) => i) : sections.slice(1).map((_, i) => i + 1);
  for (const i of inner) {
    const [before, after] = [sections[(i + sections.length - 1) % sections.length]!, sections[i]!];
    const a = before.runs.at(-1)?.to === before.to ? before.runs.at(-1)! : null;
    const b = after.runs[0]?.from === after.from ? after.runs[0]! : null;
    const here = tips[i]!;
    const tip = a && b ? meet(a, b) : a || b ? onto((a ?? b)!, here) : null;
    if (tip && size(sub(tip, here)) < 2) tips[i] = tip;
  }
  if (closed) tips[sections.length] = tips[0]!;
  return tips;
}
