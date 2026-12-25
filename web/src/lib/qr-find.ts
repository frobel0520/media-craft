/** 在照片裡找出 QR Code：定位圖案 → 透視 → 讀出每一格，自行撰寫。 */
import { alignmentCenters, formatCells, Grid, MAX_VERSION } from './qr-code';
import { decodeQr } from './qr-decode';
import { localLevels, type CodeCorners, type GrayImage, type Point } from './gray-image';

export interface FoundQr {
  text: string;
  corners: CodeCorners;
}

/** 角落的定位圖案；`unit` 是一格的寬度。 */
type Mark = Point & { unit: number; count: number };

const MAX_MARKS = 40;
const MAX_TRIPLES = 60;
/** 比附近平均暗多少才算深色，濾掉雜訊。 */
const DARK_BIAS = 3;

const subtract = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const lengthOf = ({ x, y }: Point) => Math.hypot(x, y);

/** 一張圖片與分好深淺的結果。 */
class Shades {
  readonly width: number;
  readonly height: number;
  readonly dark: Uint8Array;
  /** 每個點比附近平均暗多少。 */
  readonly depth: Int16Array;

  constructor(image: GrayImage, radius: number) {
    this.width = image.width;
    this.height = image.height;
    const levels = localLevels(image, radius);
    this.depth = new Int16Array(levels.length);
    this.dark = new Uint8Array(levels.length);
    for (let at = 0; at < levels.length; at++) {
      this.depth[at] = levels[at]! - image.data[at]!;
      this.dark[at] = Number(this.depth[at]! > DARK_BIAS);
    }
  }

  isInside(x: number, y: number) {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  /** 比附近平均暗多少；圖片外當成淺色。 */
  depthAt(x: number, y: number): number {
    const [left, top] = [Math.floor(x), Math.floor(y)];
    return this.isInside(left, top) ? this.depth[top * this.width + left]! : -DARK_BIAS;
  }

  /** 從深色的中心往外走，走完「深、淺、深」時的距離；沒有這個形狀是 null。 */
  reach({ x, y }: Point, towards: Point, limit: number): number | null {
    let turns = 0;
    for (let distance = 0; distance <= limit; distance += 0.5) {
      const [atX, atY] = [Math.floor(x + towards.x * distance), Math.floor(y + towards.y * distance)];
      const inside = this.isInside(atX, atY);
      const dark = inside && this.dark[atY * this.width + atX] === 1;
      if (dark !== (turns % 2 === 0)) turns++;
      if (turns === 3) return distance;
      if (!inside) return null;
    }
    return null;
  }
}

/** 深、淺、深、淺、深是不是 1:1:3:1:1。 */
function isMarkShape(a: number, b: number, c: number, d: number, e: number): boolean {
  const unit = (a + b + c + d + e) / 7;
  const loose = unit * 0.5 + 0.6;
  return unit >= 0.9 && Math.abs(a - unit) < loose && Math.abs(b - unit) < loose && Math.abs(d - unit) < loose && Math.abs(e - unit) < loose
    && Math.abs(c - unit * 3) < loose * 2;
}

/** 從中間的深色往兩邊量五段；形狀對的話回傳總長與中心。 */
function measure({ dark, width, height }: Shades, x: number, y: number, vertical: boolean, limit: number): { total: number; center: number } | null {
  const [step, start, end, base] = vertical ? [width, y, height, x] : [1, x, width, y * width];
  const isDark = (at: number) => dark[base + at * step] === 1;
  const runs = [0, 0, 0, 0, 0];
  let at = start;
  while (at >= 0 && isDark(at)) { runs[2]!++; at--; }
  while (at >= 0 && !isDark(at) && runs[1]! <= limit) { runs[1]!++; at--; }
  while (at >= 0 && isDark(at) && runs[0]! <= limit) { runs[0]!++; at--; }
  const from = at + 1;
  at = start + 1;
  while (at < end && isDark(at)) { runs[2]!++; at++; }
  while (at < end && !isDark(at) && runs[3]! <= limit) { runs[3]!++; at++; }
  while (at < end && isDark(at) && runs[4]! <= limit) { runs[4]!++; at++; }
  if (!isMarkShape(runs[0]!, runs[1]!, runs[2]!, runs[3]!, runs[4]!)) return null;
  return { total: at - from, center: from + runs[0]! + runs[1]! + runs[2]! / 2 };
}

function findMarks(shades: Shades): Mark[] {
  const { dark, width, height } = shades;
  const marks: Mark[] = [];
  const edges = new Int32Array(width + 2);
  for (let y = 0; y < height; y++) {
    let count = 0;
    let previous = 0;
    for (let x = 0; x < width; x++) {
      const now = dark[y * width + x]!;
      if (now !== previous) {
        edges[count++] = x;
        previous = now;
      }
    }
    if (previous) edges[count++] = width;
    // 偶數個邊開始的是深色。
    for (let at = 0; at + 5 < count; at += 2) {
      const [a, b, c, d, e, f] = [edges[at]!, edges[at + 1]!, edges[at + 2]!, edges[at + 3]!, edges[at + 4]!, edges[at + 5]!];
      if (!isMarkShape(b - a, c - b, d - c, e - d, f - e)) continue;
      const limit = f - a;
      const down = measure(shades, Math.floor((c + d) / 2), y, true, limit);
      if (!down) continue;
      const across = measure(shades, Math.floor((c + d) / 2), Math.floor(down.center), false, limit);
      if (!across) continue;
      const found = { x: across.center, y: down.center, unit: (across.total + down.total) / 14 };
      const same = marks.find((mark) => Math.abs(mark.x - found.x) < mark.unit * 2 && Math.abs(mark.y - found.y) < mark.unit * 2);
      if (same) {
        const weight = 1 / ++same.count;
        same.x += (found.x - same.x) * weight;
        same.y += (found.y - same.y) * weight;
        same.unit += (found.unit - same.unit) * weight;
      } else marks.push({ ...found, count: 1 });
    }
  }
  // 斜的方向也要是同樣的形狀，才不會把文字與條紋算進來。
  const isRound = (mark: Mark) => [[1, 1], [1, -1]].every(([x, y]) => {
    const towards = { x: x! * Math.SQRT1_2, y: y! * Math.SQRT1_2 };
    const [ahead, behind] = [shades.reach(mark, towards, mark.unit * 9), shades.reach(mark, { x: -towards.x, y: -towards.y }, mark.unit * 9)];
    return ahead !== null && behind !== null && Math.max(ahead, behind) < Math.min(ahead, behind) * 2;
  });
  return marks.filter(isRound).sort((a, b) => b.count / b.unit - a.count / a.unit).slice(0, MAX_MARKS);
}

type Triple = { corner: Mark; right: Mark; below: Mark; misfit: number };

/** 挑出像同一個 QR Code 的三個角，最像的排前面。 */
function pickTriples(marks: readonly Mark[]): Triple[] {
  const triples: Triple[] = [];
  marks.forEach((a, first) => marks.slice(first + 1).forEach((b, second) => {
    marks.slice(first + second + 2).forEach((c, third) => {
      const units = [a.unit, b.unit, c.unit];
      const stretch = Math.max(...units) / Math.min(...units);
      if (stretch > 2.5) return;
      const sides = [[a, b, c], [b, a, c], [c, a, b]] as const;
      // 最長的一邊對面就是左上角。
      const [corner, one, other] = [...sides].sort((p, q) => lengthOf(subtract(q[1], q[2])) - lengthOf(subtract(p[1], p[2])))[0]!;
      const [u, v] = [subtract(one, corner), subtract(other, corner)];
      const [longer, shorter] = [Math.max(lengthOf(u), lengthOf(v)), Math.min(lengthOf(u), lengthOf(v))];
      const lean = Math.abs(u.x * v.x + u.y * v.y) / (longer * shorter);
      if (shorter < corner.unit * 8 || longer > shorter * 2.6 || lean > 0.7) return;
      const clockwise = u.x * v.y - u.y * v.x > 0;
      triples.push({
        corner, right: clockwise ? one : other, below: clockwise ? other : one,
        // 斜拍時形狀本來就不正；清楚的定位圖案排在前面，先試。
        misfit: (longer / shorter - 1) + lean + (stretch - 1) + (first * 3 + second * 2 + third) * 0.04,
      });
    });
  }));
  return triples.sort((a, b) => a.misfit - b.misfit).slice(0, MAX_TRIPLES);
}

/**
 * 格子到圖片的透視。三個定位圖案的中心固定三個點，`tiltX`、`tiltY` 是另外兩個角比左上角遠多少，合起來剛好決定整個透視。
 */
class View {
  constructor(readonly size: number, readonly values: readonly number[]) {}

  /** 直接寫進 `into`，避免每一格都建立新的物件。 */
  place(x: number, y: number, into: Point): void {
    const [cornerX, cornerY, rightX, rightY, belowX, belowY, tiltX, tiltY] = this.values as [number, number, number, number, number, number, number, number];
    const across = (x - 3.5) / (this.size - 7);
    const down = (y - 3.5) / (this.size - 7);
    const [a, b, c] = [1 - across - down, across * tiltX, down * tiltY];
    const total = a + b + c;
    into.x = (cornerX * a + rightX * b + belowX * c) / total;
    into.y = (cornerY * a + rightY * b + belowY * c) / total;
  }

  with(index: number, value: number): View {
    return new View(this.size, this.values.map((each, at) => (at === index ? value : each)));
  }
}

/** 每一格看靠近四個角的地方；只看中心的話，偏了半格也分不出來。 */
const nearCorners = (x: number, y: number, sign: number) => [[0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]].flatMap(([across, down]) => [x + across!, y + down!, sign]);

const grids = new Map<number, { grid: Grid; known: Float32Array; timing: readonly [Float32Array, Float32Array] }>();

/** 固定圖案的位置與深淺：x、y、深色是 1 淺色是 -1。格式資訊還不知道內容，不算。 */
function patternsOf(version: number) {
  let patterns = grids.get(version);
  if (!patterns) {
    const grid = new Grid(version);
    const { size } = grid;
    const skipped = new Set(formatCells(size).flat().map(([x, y]) => y * size + x));
    const known: number[] = [];
    grid.fixed.forEach((fixed, at) => {
      if (fixed && !skipped.has(at)) known.push(...nearCorners(at % size, Math.floor(at / size), grid.dark[at] ? 1 : -1));
    });
    const line = Array.from({ length: size - 16 }, (_, index) => index + 8);
    patterns = {
      grid, known: Float32Array.from(known),
      timing: [Float32Array.from(line.flatMap((at) => [at + 0.5, 6.5, at % 2 ? -1 : 1])), Float32Array.from(line.flatMap((at) => [6.5, at + 0.5, at % 2 ? -1 : 1]))],
    };
    grids.set(version, patterns);
  }
  return patterns;
}

/** 固定圖案符合的程度，-1 到 1。 */
function score(shades: Shades, view: View, cells: Float32Array, contrast: number): number {
  // 執行上百萬次，所以把 `View.place` 和 `depthAt` 展開寫。
  const [cornerX, cornerY, rightX, rightY, belowX, belowY, tiltX, tiltY] = view.values as [number, number, number, number, number, number, number, number];
  const { depth, width, height } = shades;
  const span = view.size - 7;
  let total = 0;
  for (let at = 0; at < cells.length; at += 3) {
    const across = (cells[at]! - 3.5) / span;
    const down = (cells[at + 1]! - 3.5) / span;
    const a = 1 - across - down;
    const b = across * tiltX;
    const c = down * tiltY;
    const x = Math.floor((cornerX * a + rightX * b + belowX * c) / (a + b + c));
    const y = Math.floor((cornerY * a + rightY * b + belowY * c) / (a + b + c));
    const value = x >= 0 && y >= 0 && x < width && y < height ? depth[y * width + x]! / contrast : -1;
    total += (value > 1 ? 1 : value < -1 ? -1 : value) * cells[at + 2]!;
  }
  return (total * 3) / cells.length;
}

/** 一個定位圖案沿著兩個方向各多寬。 */
function spans(shades: Shades, mark: Mark, u: Point, v: Point): [number, number] {
  return [u, v].map((direction) => {
    const length = lengthOf(direction);
    const towards = { x: direction.x / length, y: direction.y / length };
    const ahead = shades.reach(mark, towards, mark.unit * 8);
    const behind = shades.reach(mark, { x: -towards.x, y: -towards.y }, mark.unit * 8);
    // 量的是橫直方向的寬度，斜的時候要換算。
    const guess = mark.unit * 7 * Math.max(Math.abs(towards.x), Math.abs(towards.y));
    return ahead !== null && behind !== null ? ahead + behind : ahead !== null ? ahead * 2 : behind !== null ? behind * 2 : guess;
  }) as [number, number];
}

const TIMING_MIN_SCORE = 0.35;
/** 由大小推算的遠近可能差多少。 */
const TILT_RANGE = 0.18;

/** 依時序圖案決定有幾格與透視。 */
function estimateView(shades: Shades, { corner, right, below }: Triple): { version: number; view: View; contrast: number } | null {
  const [u, v] = [subtract(right, corner), subtract(below, corner)];
  const [atCorner, atRight, atBelow] = [corner, right, below].map((mark) => spans(shades, mark, u, v)) as [[number, number], [number, number], [number, number]];
  const wide = (lengthOf(u) * 14) / (atCorner[0] + atRight[0]) + 7;
  const tall = (lengthOf(v) * 14) / (atCorner[1] + atBelow[1]) + 7;
  if (Math.max(wide, tall) > Math.min(wide, tall) * 1.35) return null;
  const guess = Math.round(((wide + tall) / 2 - 17) / 4);
  // 越遠看起來越小：面積和距離的三次方成反比。
  const area = ([a, b]: [number, number]) => a * b;
  const clampTilt = (value: number) => Math.max(0.6, Math.min(1.6, value));
  const tilts = [clampTilt(Math.cbrt(area(atCorner) / area(atRight))), clampTilt(Math.cbrt(area(atCorner) / area(atBelow)))] as const;
  const contrast = Math.max(6, (shades.depthAt(corner.x, corner.y) + shades.depthAt(right.x, right.y) + shades.depthAt(below.x, below.y)) / 6);

  let best: { version: number; view: View; score: number } | null = null;
  const reach = Math.max(1, Math.round(guess * 0.1));
  for (let version = Math.max(1, guess - reach); version <= Math.min(MAX_VERSION, guess + reach); version++) {
    const { timing } = patternsOf(version);
    const size = 17 + version * 4;
    let view = new View(size, [corner.x, corner.y, right.x, right.y, below.x, below.y, ...tilts]);
    let total = 0;
    // 上面那一排只受 tiltX 影響，左邊那一排只受 tiltY 影響，可以分開找。
    for (const [index, cells] of [[6, timing[0]], [7, timing[1]]] as const) {
      const step = 0.8 / size;
      let top = { value: tilts[index - 6]!, score: -1 };
      for (let offset = -Math.ceil(TILT_RANGE / step); offset * step <= TILT_RANGE; offset++) {
        const value = tilts[index - 6]! + offset * step;
        const now = score(shades, view.with(index, value), cells, contrast) - Math.abs(offset * step) * 0.2;
        if (now > top.score) top = { value, score: now };
      }
      view = view.with(index, top.value);
      total += top.score / 2;
    }
    if (!best || total > best.score) best = { version, view, score: total };
  }
  return best && best.score > TIMING_MIN_SCORE ? { ...best, contrast } : null;
}

/** 每次只動一個數字，讓固定圖案更符合；越動越小步。 */
function refine(shades: Shades, view: View, cells: Float32Array, contrast: number, unit: number): View {
  let best = view;
  let bestScore = score(shades, view, cells, contrast);
  for (let step = 0.6; step > 0.08; step /= 2) {
    for (let round = 0; round < 3; round++) {
      let moved = false;
      for (let index = 0; index < 8; index++) {
        const amount = index < 6 ? unit * step : step / view.size;
        for (const sign of [1, -1]) {
          const next = best.with(index, best.values[index]! + sign * amount);
          const now = score(shades, next, cells, contrast);
          if (now > bestScore) {
            [best, bestScore, moved] = [next, now, true];
            break;
          }
        }
      }
      if (!moved) break;
    }
  }
  return best;
}

/** 紙張彎曲或鏡頭變形時，每個對齊圖案各偏一點；回傳每一格要補多少。 */
function bend(shades: Shades, view: View, version: number, contrast: number): ((x: number, y: number) => Point) | null {
  const size = 17 + version * 4;
  const stops = alignmentCenters(version, size);
  const point = { x: 0, y: 0 };
  const offsets = new Map<string, Point>();
  const fit = (centerX: number, centerY: number, dx: number, dy: number) => {
    let total = 0;
    for (let y = -2; y <= 2; y++) {
      for (let x = -2; x <= 2; x++) {
        view.place(centerX + x + 0.5 + dx, centerY + y + 0.5 + dy, point);
        const wanted = Math.max(Math.abs(x), Math.abs(y)) === 1 ? -1 : 1;
        total += Math.max(-1, Math.min(1, shades.depthAt(point.x, point.y) / contrast)) * wanted;
      }
    }
    return total / 25;
  };
  for (const x of stops) {
    for (const y of stops) {
      const isCorner = (x === 6 && y === 6) || (x === 6 && y === size - 7) || (x === size - 7 && y === 6);
      let best = { dx: 0, dy: 0, score: isCorner ? 1 : fit(x, y, 0, 0) };
      if (!isCorner) {
        for (let dy = -2; dy <= 2; dy += 0.25) {
          for (let dx = -2; dx <= 2; dx += 0.25) {
            const now = fit(x, y, dx, dy) - Math.hypot(dx, dy) * 0.05;
            if (now > best.score) best = { dx, dy, score: now };
          }
        }
      }
      offsets.set(`${x},${y}`, best.score > 0.4 ? { x: best.dx, y: best.dy } : { x: 0, y: 0 });
    }
  }
  if ([...offsets.values()].every(({ x, y }) => Math.abs(x) + Math.abs(y) < 0.3)) return null;
  const cellOf = (at: number) => {
    let index = 0;
    while (index < stops.length - 2 && at > stops[index + 1]!) index++;
    const share = (at - stops[index]!) / (stops[index + 1]! - stops[index]!);
    return [stops[index]!, stops[index + 1]!, share] as const;
  };
  return (x, y) => {
    const [left, right, across] = cellOf(x);
    const [top, bottom, down] = cellOf(y);
    const mix = (key: 'x' | 'y') => {
      const at = (column: number, row: number) => offsets.get(`${column},${row}`)![key];
      return (at(left, top) * (1 - across) + at(right, top) * across) * (1 - down) + (at(left, bottom) * (1 - across) + at(right, bottom) * across) * down;
    };
    return { x: mix('x'), y: mix('y') };
  };
}

const SPOTS = [[0.5, 0.5], [0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7]] as const;

function read(shades: Shades, view: View, version: number, shift: ((x: number, y: number) => Point) | null): string | null {
  const { grid } = patternsOf(version);
  const { size } = grid;
  const dark = new Uint8Array(size * size);
  const point = { x: 0, y: 0 };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const moved = shift?.(x, y);
      let total = 0;
      SPOTS.forEach(([across, down], index) => {
        view.place(x + across + (moved?.x ?? 0), y + down + (moved?.y ?? 0), point);
        total += shades.depthAt(point.x, point.y) * (index ? 1 : 2);
      });
      dark[y * size + x] = Number(total > 0);
    }
  }
  const decoded = decodeQr({ size, isDark: (x, y) => dark[y * size + x] === 1 }, grid)
    // 鏡子裡或從背面看的是左右相反的。
    ?? decodeQr({ size, isDark: (x, y) => dark[x * size + y] === 1 }, grid);
  return decoded?.text ?? null;
}

function readTriple(shades: Shades, triple: Triple): FoundQr | null {
  const estimate = estimateView(shades, triple);
  if (!estimate) return null;
  const { version, contrast } = estimate;
  const { known } = patternsOf(version);
  const unit = lengthOf(subtract(triple.right, triple.corner)) / (10 + version * 4);
  const view = refine(shades, estimate.view, known, contrast, unit);
  let text = read(shades, view, version, null);
  if (text === null && version > 1) {
    const shift = bend(shades, view, version, contrast);
    if (shift) text = read(shades, view, version, shift);
  }
  if (text === null) return null;
  const { size } = view;
  const corners = ([[0, 0], [size, 0], [size, size], [0, size]] as const).map(([x, y]) => {
    const point = { x: 0, y: 0 };
    view.place(x, y, point);
    return point;
  });
  return { text, corners: corners as unknown as CodeCorners };
}

/** 找出圖片裡所有讀得到的 QR Code。`radius` 是分辨深淺時看多大的範圍。 */
export function findQrCodes(image: GrayImage, radius = 24): FoundQr[] {
  const shades = new Shades(image, radius);
  const found: FoundQr[] = [];
  const used = new Set<Mark>();
  for (const triple of pickTriples(findMarks(shades))) {
    const { corner, right, below } = triple;
    if (used.has(corner) || used.has(right) || used.has(below)) continue;
    const code = readTriple(shades, triple);
    if (!code) continue;
    found.push(code);
    for (const mark of [corner, right, below]) used.add(mark);
  }
  return found;
}
