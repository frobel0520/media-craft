/** SVG 的座標與路徑：解析 `d`、把基本圖形換成路徑、計算範圍。 */

/** a b c d e f，和 SVG、PDF 的寫法相同。 */
export type Matrix = readonly [number, number, number, number, number, number];
export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** 先套用 `inner`，再套用 `outer`。 */
export const multiply = ([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix => (
  [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f]);
export const apply = ([a, b, c, d, e, f]: Matrix, x: number, y: number): [x: number, y: number] => [a * x + c * y + e, b * x + d * y + f];
export const determinant = ([a, b, c, d]: Matrix) => a * d - b * c;
export function invert(matrix: Matrix): Matrix | null {
  const [a, b, c, d, e, f] = matrix;
  const size = determinant(matrix);
  if (!Number.isFinite(1 / size)) return null;
  return [d / size, -b / size, -c / size, a / size, (c * f - d * e) / size, (b * e - a * f) / size];
}

export interface Bounds { left: number; top: number; right: number; bottom: number }
export const NOWHERE: Bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
export const isEmpty = ({ left, right, top, bottom }: Bounds) => !(left <= right && top <= bottom);
export const join = (one: Bounds, other: Bounds): Bounds => ({
  left: Math.min(one.left, other.left), top: Math.min(one.top, other.top), right: Math.max(one.right, other.right), bottom: Math.max(one.bottom, other.bottom),
});
export function moveBounds(bounds: Bounds, matrix: Matrix): Bounds {
  if (isEmpty(bounds)) return NOWHERE;
  const { left, top, right, bottom } = bounds;
  const corners = [apply(matrix, left, top), apply(matrix, right, top), apply(matrix, left, bottom), apply(matrix, right, bottom)];
  const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

/** 路徑。`kinds` 每個字母是一段：M 移動、L 直線、C 曲線、Z 封口；c 也是曲線，但只是一段弧線的中途，那裡不是頂點。 */
export class Path {
  kinds = '';
  points: number[] = [];
  private start: [number, number] = [0, 0];
  private open = false;

  /** 目前的位置。 */
  get at(): [x: number, y: number] {
    return this.kinds.endsWith('Z') || !this.points.length ? this.start : [this.points.at(-2)!, this.points.at(-1)!];
  }

  move(x: number, y: number) {
    this.start = [x, y];
    this.open = false;
    this.add('M', x, y);
  }

  line(x: number, y: number) {
    this.begin();
    this.add('L', x, y);
  }

  curve(x1: number, y1: number, x2: number, y2: number, x: number, y: number, ends = true) {
    this.begin();
    this.add(ends ? 'C' : 'c', x1, y1, x2, y2, x, y);
  }

  close() {
    if (this.kinds && !this.kinds.endsWith('Z')) this.kinds += 'Z';
    this.open = false;
  }

  /** 封口之後直接接著畫的，從封口的地方重新開始。 */
  private begin() {
    if (!this.open && this.kinds.endsWith('Z')) this.add('M', ...this.start);
    this.open = true;
  }

  private add(kind: string, ...points: number[]) {
    this.kinds += kind;
    this.points.push(...points);
  }

  /** 橢圓弧，依 SVG 規格附錄的算法換成曲線。 */
  arc(rx: number, ry: number, tilt: number, large: boolean, sweep: boolean, x: number, y: number) {
    const [fromX, fromY] = this.at;
    [rx, ry] = [Math.abs(rx), Math.abs(ry)];
    if (fromX === x && fromY === y) return;
    if (!rx || !ry) return this.line(x, y);
    const [cos, sin] = [Math.cos((tilt * Math.PI) / 180), Math.sin((tilt * Math.PI) / 180)];
    const [halfX, halfY] = [(fromX - x) / 2, (fromY - y) / 2];
    const [px, py] = [cos * halfX + sin * halfY, cos * halfY - sin * halfX];
    const grow = Math.sqrt(Math.max(1, (px / rx) ** 2 + (py / ry) ** 2));
    rx *= grow;
    ry *= grow;
    const below = (rx * py) ** 2 + (ry * px) ** 2;
    const factor = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, ((rx * ry) ** 2 - below) / below));
    const [cx, cy] = [(factor * rx * py) / ry, (-factor * ry * px) / rx];
    const from = Math.atan2((py - cy) / ry, (px - cx) / rx);
    let turn = Math.atan2((-py - cy) / ry, (-px - cx) / rx) - from;
    if (sweep && turn < 0) turn += 2 * Math.PI;
    if (!sweep && turn > 0) turn -= 2 * Math.PI;
    const matrix: Matrix = [cos * rx, sin * rx, -sin * ry, cos * ry, cos * cx - sin * cy + (fromX + x) / 2, sin * cx + cos * cy + (fromY + y) / 2];
    const count = Math.max(1, Math.ceil(Math.abs(turn) / (Math.PI / 2) - 1e-6));
    const reach = (4 / 3) * Math.tan(turn / count / 4);
    for (let index = 0; index < count; index++) {
      const [one, two] = [from + (turn * index) / count, from + (turn * (index + 1)) / count];
      const last = index === count - 1;
      this.curve(
        ...apply(matrix, Math.cos(one) - reach * Math.sin(one), Math.sin(one) + reach * Math.cos(one)),
        ...apply(matrix, Math.cos(two) + reach * Math.sin(two), Math.sin(two) - reach * Math.cos(two)),
        ...(last ? [x, y] as const : apply(matrix, Math.cos(two), Math.sin(two))), last,
      );
    }
  }
}

const NUMBER = /[\s,]*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/iy;
const FLAG = /[\s,]*([01])/y;
const COMMAND = /[\s,]*([a-z])/iy;
const COUNTS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** 讀 `d`。寫錯的地方之後都不畫，和瀏覽器一樣。 */
export function parsePath(d: string): Path {
  const path = new Path();
  let at = 0;
  const read = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const found = pattern.exec(d);
    if (found) at = pattern.lastIndex;
    return found?.[1];
  };
  /** 上一段曲線的控制點，S 與 T 要接著用。 */
  let cubic: [number, number] | null = null;
  let quadratic: [number, number] | null = null;
  for (let command = read(COMMAND); command; command = read(COMMAND)) {
    const upper = command.toUpperCase();
    const count = COUNTS[upper];
    if (count === undefined || (!path.kinds && upper !== 'M')) break;
    if (upper === 'Z') {
      path.close();
      cubic = quadratic = null;
      continue;
    }
    let first = true;
    for (;;) {
      const before = at;
      const values: number[] = [];
      while (values.length < count) {
        const value = read(upper === 'A' && (values.length === 3 || values.length === 4) ? FLAG : NUMBER);
        if (value === undefined) break;
        values.push(Number(value));
      }
      if (values.length < count) {
        if (first || values.length) return path;
        at = before;
        break;
      }
      const [x, y] = path.at;
      const [dx, dy] = command === upper ? [0, 0] : [x, y];
      const to = (index: number): [number, number] => [values[index]! + dx, values[index + 1]! + dy];
      let [nextCubic, nextQuadratic]: Array<[number, number] | null> = [null, null];
      switch (upper) {
        case 'M': if (first) path.move(...to(0)); else path.line(...to(0)); break;
        case 'L': path.line(...to(0)); break;
        case 'H': path.line(values[0]! + dx, y); break;
        case 'V': path.line(x, values[0]! + dy); break;
        case 'C': path.curve(...to(0), ...to(2), ...to(4)); nextCubic = to(2); break;
        case 'S': path.curve(...(cubic ? [2 * x - cubic[0], 2 * y - cubic[1]] as const : [x, y] as const), ...to(0), ...to(2)); nextCubic = to(0); break;
        case 'A': path.arc(values[0]!, values[1]!, values[2]!, values[3] === 1, values[4] === 1, ...to(5)); break;
        default: {
          const control: [number, number] = upper === 'Q' ? to(0) : quadratic ? [2 * x - quadratic[0], 2 * y - quadratic[1]] : [x, y];
          const [endX, endY] = to(upper === 'Q' ? 2 : 0);
          path.curve(x + (2 / 3) * (control[0] - x), y + (2 / 3) * (control[1] - y), endX + (2 / 3) * (control[0] - endX), endY + (2 / 3) * (control[1] - endY), endX, endY);
          nextQuadratic = control;
        }
      }
      [cubic, quadratic] = [nextCubic!, nextQuadratic!];
      first = false;
    }
  }
  return path;
}

export function ellipsePath(cx: number, cy: number, rx: number, ry: number): Path {
  const path = new Path();
  path.move(cx + rx, cy);
  path.arc(rx, ry, 0, false, true, cx, cy + ry);
  path.arc(rx, ry, 0, false, true, cx - rx, cy);
  path.arc(rx, ry, 0, false, true, cx, cy - ry);
  path.arc(rx, ry, 0, false, true, cx + rx, cy);
  path.close();
  return path;
}

export function rectPath(x: number, y: number, width: number, height: number, rx = 0, ry = 0): Path {
  const path = new Path();
  [rx, ry] = [Math.min(rx, width / 2), Math.min(ry, height / 2)];
  const [right, bottom] = [x + width, y + height];
  const corner = (toX: number, toY: number) => { if (rx && ry) path.arc(rx, ry, 0, false, true, toX, toY); };
  if (!rx || !ry) rx = ry = 0;
  path.move(x + rx, y);
  path.line(right - rx, y);
  corner(right, y + ry);
  path.line(right, bottom - ry);
  corner(right - rx, bottom);
  path.line(x + rx, bottom);
  corner(x, bottom - ry);
  path.line(x, y + ry);
  corner(x + rx, y);
  path.close();
  return path;
}

export function linesPath(points: string, closed: boolean): Path {
  const path = new Path();
  const values = points.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi)?.map(Number) ?? [];
  for (let index = 0; index + 1 < values.length; index += 2) {
    if (index) path.line(values[index]!, values[index + 1]!); else path.move(values[index]!, values[index + 1]!);
  }
  if (closed) path.close();
  return path;
}

/** 每一段的種類、起點與它的座標在 `points` 的哪裡。 */
export function* segments({ kinds, points }: Path): Generator<{ kind: string; at: number; from: readonly [number, number] }> {
  let at = 0;
  let [start, from]: Array<readonly [number, number]> = [[0, 0], [0, 0]];
  for (const kind of kinds) {
    yield { kind, at, from: from! };
    if (kind === 'Z') from = start;
    else {
      at += kind === 'C' || kind === 'c' ? 6 : 2;
      from = [points[at - 2]!, points[at - 1]!];
      if (kind === 'M') start = from;
    }
  }
}

/** 每一筆（從移動到下一次移動）各自成一條路徑。 */
export function strokesOf(path: Path): Path[] {
  const all: Path[] = [];
  let at = 0;
  for (const kinds of path.kinds.match(/M[^M]*/g) ?? []) {
    const one = new Path();
    one.kinds = kinds;
    const count = 2 * kinds.replace(/Z/g, '').length + 4 * kinds.replace(/[^Cc]/g, '').length;
    one.points = path.points.slice(at, at += count);
    all.push(one);
  }
  return all;
}

export function joinPaths(paths: readonly Path[]): Path {
  const all = new Path();
  for (const { kinds, points } of paths) {
    all.kinds += kinds;
    for (const value of points) all.points.push(value);
  }
  return all;
}

/** 所有的點都在同一條直線上，沒有面積；填色時要跳過，PDF 閱讀器會把它畫成一條細線。 */
export function isFlat({ points }: Path): boolean {
  const [x, y] = points as [number, number];
  let far = 2;
  const reach = (at: number) => Math.hypot(points[at]! - x, points[at + 1]! - y);
  for (let at = 2; at < points.length; at += 2) if (reach(at) > reach(far)) far = at;
  const length = points.length > 2 ? reach(far) : 0;
  if (!length) return true;
  const [dx, dy] = [(points[far]! - x) / length, (points[far + 1]! - y) / length];
  for (let at = 2; at < points.length; at += 2) if (Math.abs((points[at]! - x) * dy - (points[at + 1]! - y) * dx) > length * 1e-6) return false;
  return true;
}

/** 整條路徑多長。 */
export function pathLength(path: Path): number {
  let [total, startX, startY] = [0, 0, 0];
  const { points } = path;
  for (const { kind, at, from: [x, y] } of segments(path)) {
    if (kind === 'M') [startX, startY] = [points[at]!, points[at + 1]!];
    else if (kind === 'Z') total += Math.hypot(startX - x, startY - y);
    else if (kind === 'L') total += Math.hypot(points[at]! - x, points[at + 1]! - y);
    else {
      let [lastX, lastY] = [x, y];
      for (let step = 1; step <= 64; step++) {
        const [t, u] = [step / 64, 1 - step / 64];
        const mix = (side: 0 | 1, first: number) => u * u * u * first + 3 * u * u * t * points[at + side]! + 3 * u * t * t * points[at + 2 + side]! + t * t * t * points[at + 4 + side]!;
        const [nextX, nextY] = [mix(0, x), mix(1, y)];
        total += Math.hypot(nextX - lastX, nextY - lastY);
        [lastX, lastY] = [nextX, nextY];
      }
    }
  }
  return total;
}

/** 不含線條粗細的範圍；曲線算到最外面的地方，不是控制點。 */
export function pathBounds(path: Path, matrix: Matrix = IDENTITY): Bounds {
  let bounds = NOWHERE;
  const reach = ([x, y]: readonly [number, number]) => { bounds = join(bounds, { left: x, right: x, top: y, bottom: y }); };
  const { points } = path;
  const place = (at: number) => apply(matrix, points[at]!, points[at + 1]!);
  for (const { kind, at, from } of segments(path)) {
    if (kind === 'Z') continue;
    // 只有移動、後面沒有畫東西的不算。
    if (kind === 'M') continue;
    const start = apply(matrix, ...from);
    reach(start);
    if (kind === 'L') {
      reach(place(at));
      continue;
    }
    const [one, two, end] = [place(at), place(at + 2), place(at + 4)];
    reach(end);
    for (const axis of [0, 1] as const) {
      const [p0, p1, p2, p3] = [start[axis], one[axis], two[axis], end[axis]];
      const [a, b, c] = [-p0 + 3 * p1 - 3 * p2 + p3, 2 * (p0 - 2 * p1 + p2), p1 - p0];
      const roots = Math.abs(a) < 1e-9 ? [-c / b] : [1, -1].map((sign) => (-b + sign * Math.sqrt(b * b - 4 * a * c)) / (2 * a));
      for (const t of roots) {
        if (!(t > 0 && t < 1)) continue;
        const spot = (way: 0 | 1) => (1 - t) ** 3 * start[way] + 3 * (1 - t) ** 2 * t * one[way] + 3 * (1 - t) * t * t * two[way] + t ** 3 * end[way];
        reach([spot(0), spot(1)]);
      }
    }
  }
  return bounds;
}

/** 讀 `transform` 這類屬性。寫錯時整個不算。 */
export function parseTransform(text: string | null): Matrix {
  let matrix = IDENTITY;
  let rest = text ?? '';
  for (;;) {
    const found = /^[\s,]*(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/.exec(rest);
    if (!found) return rest.trim() ? IDENTITY : matrix;
    rest = rest.slice(found[0].length);
    const values = found[2]!.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi)?.map(Number) ?? [];
    const [a = 0, b, c] = values;
    const tan = Math.tan((a * Math.PI) / 180);
    const [cos, sin] = [Math.cos((a * Math.PI) / 180), Math.sin((a * Math.PI) / 180)];
    const [x, y] = [b ?? 0, c ?? 0];
    const steps: Record<string, Matrix> = {
      matrix: values.length === 6 ? values as unknown as Matrix : IDENTITY, translate: [1, 0, 0, 1, a, b ?? 0], scale: [a, 0, 0, b ?? a, 0, 0],
      rotate: [cos, sin, -sin, cos, x - cos * x + sin * y, y - sin * x - cos * y], skewX: [1, 0, tan, 1, 0, 0], skewY: [1, tan, 0, 1, 0, 0],
    };
    matrix = multiply(matrix, steps[found[1]!]!);
  }
}
