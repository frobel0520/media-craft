import type { Point } from './retouch';

/** 紙張的四個角：左上、右上、右下、左下。以佔照片寬高的比例表示，換解析度時不必重算。 */
export type Corners = readonly [Point, Point, Point, Point];
/** RGBA 像素。 */
export type Pixels = { data: Uint8ClampedArray; width: number; height: number };

/** 找線條時的最長邊；小一點，紙上的文字會糊成一片，不會被當成邊線。 */
const SEARCH_SIDE = 320;
const ANGLES = 180;
/** 每個方向最多留幾條線。 */
const LINES = 14;
/** 紙張至少要佔照片多大。 */
const MIN_AREA = 0.12;
/** 往內縮一點，紙邊微微翹起時才不會帶進桌面的顏色。 */
const INSET = 0.006;
/** 紙與背景至少要差多少亮度（0–255）。 */
const MIN_CONTRAST = 14;

type Plane = { data: Float32Array; width: number; height: number };
/** 直線 x·cos + y·sin = rho；`edge` 是照片的邊界，不是真的看到的線。 */
type Line = { cos: number; sin: number; rho: number; edge?: true };
type Edges = { dx: Float32Array; dy: Float32Array; strength: Float32Array; strong: number; width: number; height: number };

export const WHOLE_PHOTO: Corners = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

type Pick = (...values: number[]) => number;

/** 每點取三個顏色裡最小的：白紙三色都高，木桌、布料與皮膚至少有一色低，比亮度更分得開。取最大的則適合有顏色的卡片。 */
function shrink({ data, width, height }: Pixels, side: number, pick: Pick): Plane {
  const step = Math.max(1, Math.ceil(Math.max(width, height) / side));
  const small = { width: Math.floor(width / step), height: Math.floor(height / step) };
  const plane = new Float32Array(small.width * small.height);
  for (let y = 0; y < small.height; y++) {
    for (let x = 0; x < small.width; x++) {
      let sum = 0;
      for (let v = 0; v < step; v++) {
        let at = ((y * step + v) * width + x * step) * 4;
        for (let u = 0; u < step; u++, at += 4) sum += pick(data[at], data[at + 1], data[at + 2]);
      }
      plane[y * small.width + x] = sum / (step * step);
    }
  }
  return { data: plane, ...small };
}

/** 橫向與直向各平均一次。 */
function blur({ data, width, height }: Plane, radius: number): Plane {
  const pass = (source: Float32Array, length: number, lanes: number, step: number, lane: number) => {
    const result = new Float32Array(source.length);
    for (let index = 0; index < lanes; index++) {
      const start = index * lane;
      const at = (position: number) => source[start + Math.min(length - 1, Math.max(0, position)) * step];
      let sum = 0;
      for (let offset = -radius; offset <= radius; offset++) sum += at(offset);
      for (let position = 0; position < length; position++) {
        result[start + position * step] = sum / (radius * 2 + 1);
        sum += at(position + radius + 1) - at(position - radius);
      }
    }
    return result;
  };
  return { data: pass(pass(data, width, height, 1, width), height, width, width, 1), width, height };
}

function findEdges({ data, width, height }: Plane): Edges {
  const dx = new Float32Array(data.length);
  const dy = new Float32Array(data.length);
  const strength = new Float32Array(data.length);
  const sorted: number[] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = y * width + x;
      dx[at] = data[at - width + 1] - data[at - width - 1] + 2 * (data[at + 1] - data[at - 1]) + data[at + width + 1] - data[at + width - 1];
      dy[at] = data[at + width - 1] - data[at - width - 1] + 2 * (data[at + width] - data[at - width]) + data[at + width + 1] - data[at - width + 1];
      strength[at] = Math.hypot(dx[at], dy[at]) / 8;
      if (!(x & 3) && !(y & 3)) sorted.push(strength[at]);
    }
  }
  sorted.sort((a, b) => a - b);
  // 雜訊與木紋很弱；低於這個強度就不算邊線。
  return { dx, dy, strength, strong: Math.max(1.5, sorted[Math.floor(sorted.length * 0.8)] ?? 0), width, height };
}

/** 霍夫轉換：每個邊緣點投票給通過它的直線，票多的就是長直線。 */
function findLines({ dx, dy, strength, strong, width, height }: Edges): Line[] {
  const reach = Math.ceil(Math.hypot(width, height));
  const votes = new Float32Array(ANGLES * (reach * 2 + 1));
  const turns = Array.from({ length: ANGLES }, (_, index) => ({ cos: Math.cos((index * Math.PI) / ANGLES), sin: Math.sin((index * Math.PI) / ANGLES) }));
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = y * width + x;
      const here = strength[at];
      if (here < strong) continue;
      // 只留下最強的那一點，粗的邊緣才不會重複投票。
      const across = Math.abs(dx[at]) > Math.abs(dy[at]) ? 1 : width;
      if (strength[at - across] > here || strength[at + across] > here) continue;
      const facing = Math.round((Math.atan2(dy[at], dx[at]) * ANGLES) / Math.PI);
      for (let turn = facing - 5; turn <= facing + 5; turn++) {
        const angle = ((turn % ANGLES) + ANGLES) % ANGLES;
        const rho = Math.round(x * turns[angle].cos + y * turns[angle].sin) + reach;
        votes[angle * (reach * 2 + 1) + rho] += Math.min(here, strong * 4);
      }
    }
  }
  const flat: Line[] = [];
  const upright: Line[] = [];
  const order = Array.from(votes.keys()).filter((index) => votes[index] > strong * Math.min(width, height) * 0.12).sort((a, b) => votes[b] - votes[a]);
  for (const index of order) {
    const angle = Math.floor(index / (reach * 2 + 1));
    const line: Line = { ...turns[angle], rho: (index % (reach * 2 + 1)) - reach };
    const group = angle < ANGLES / 4 || angle >= (ANGLES * 3) / 4 ? upright : flat;
    if (group.length >= LINES) {
      if (flat.length >= LINES && upright.length >= LINES) break;
      continue;
    }
    if (!group.some((other) => alike(line, other, width, height))) group.push(line);
  }
  const edge = true as const;
  return [
    ...upright, { cos: 1, sin: 0, rho: 0, edge }, { cos: 1, sin: 0, rho: width - 1, edge },
    ...flat, { cos: 0, sin: 1, rho: 0, edge }, { cos: 0, sin: 1, rho: height - 1, edge },
  ];
}

/** 兩條線在照片裡幾乎重疊。 */
function alike(a: Line, b: Line, width: number, height: number): boolean {
  const upright = Math.abs(a.cos) > Math.abs(a.sin);
  const at = (line: Line, along: number) => (upright ? (line.rho - along * line.sin) / line.cos : (line.rho - along * line.cos) / line.sin);
  const length = upright ? height : width;
  return Math.abs(at(a, 0) - at(b, 0)) < 5 && Math.abs(at(a, length) - at(b, length)) < 5;
}

function cross(a: Line, b: Line): Point | null {
  const spread = a.cos * b.sin - a.sin * b.cos;
  if (Math.abs(spread) < 0.3) return null;
  return { x: (a.rho * b.sin - b.rho * a.sin) / spread, y: (b.rho * a.cos - a.rho * b.cos) / spread };
}

export function quadArea(points: readonly Point[]): number {
  return points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length];
    return sum + point.x * next.y - next.x * point.y;
  }, 0) / 2;
}

/** 四個角依順時針排列，而且沒有凹進去。 */
export function isConvex(points: readonly Point[]): boolean {
  return points.every((point, index) => {
    const next = points[(index + 1) % 4];
    const after = points[(index + 2) % 4];
    return (next.x - point.x) * (after.y - next.y) - (next.y - point.y) * (after.x - next.x) > 0;
  });
}

/** 這條邊有多少比例真的是紙的邊；紙比背景亮時算全分，相反時打折。 */
function support(from: Point, to: Point, { data }: Plane, { dx, dy, strength, strong, width, height }: Edges): number {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const inward = { x: -(to.y - from.y) / length, y: (to.x - from.x) / length };
  const samples = Math.max(8, Math.round(length / 3));
  let seen = 0;
  const brighter: number[] = [];
  const darker: number[] = [];
  for (let index = 1; index < samples; index++) {
    const along = index / samples;
    let best = 0;
    for (let shift = -1.5; shift <= 1.5; shift += 0.75) {
      const x = Math.round(from.x + (to.x - from.x) * along + inward.x * shift);
      const y = Math.round(from.y + (to.y - from.y) * along + inward.y * shift);
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const at = y * width + x;
      if (strength[at] < strong * 0.6) continue;
      const facing = (dx[at] * inward.x + dy[at] * inward.y) / (strength[at] * 8);
      best = Math.max(best, facing > 0.85 ? 1 : facing < -0.85 ? 0.75 : 0);
    }
    seen += best;
    const side = (away: number) => {
      const x = Math.round(from.x + (to.x - from.x) * along + inward.x * away);
      const y = Math.round(from.y + (to.y - from.y) * along + inward.y * away);
      return data[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))];
    };
    brighter.push(side(3) - Math.max(side(-3), side(-6), side(-9)));
    darker.push(side(-3) - Math.max(side(3), side(6), side(9)));
  }
  // 紙的邊緣，整條邊的同一側都比較亮；印在紙上的框線，越過線條後兩側一樣亮。
  const contrast = [brighter, darker].map((values) => values.sort((a, b) => a - b)[values.length >> 2]);
  return Math.max(...contrast) < MIN_CONTRAST ? 0 : seen / (samples - 1);
}

/** 把每條邊移到附近最明顯的位置，重新畫一條直線。 */
function refine(corners: Point[], plane: Plane, reach: number): Point[] {
  const read = (x: number, y: number) => {
    const left = Math.min(plane.width - 2, Math.max(0, Math.floor(x)));
    const top = Math.min(plane.height - 2, Math.max(0, Math.floor(y)));
    const [u, v] = [Math.min(1, Math.max(0, x - left)), Math.min(1, Math.max(0, y - top))];
    const at = top * plane.width + left;
    return (plane.data[at] * (1 - u) + plane.data[at + 1] * u) * (1 - v) + (plane.data[at + plane.width] * (1 - u) + plane.data[at + plane.width + 1] * u) * v;
  };
  const sides = corners.map((from, index) => {
    const to = corners[(index + 1) % 4];
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    const along = { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
    const inward = { x: -along.y, y: along.x };
    const found: Array<[position: number, shift: number]> = [];
    for (let position = length * 0.06; position < length * 0.94; position += length / 80) {
      let best = 2;
      let place = NaN;
      for (let shift = -reach; shift <= reach; shift++) {
        const x = from.x + along.x * position + inward.x * shift;
        const y = from.y + along.y * position + inward.y * shift;
        const step = Math.abs(read(x + inward.x * 1.5, y + inward.y * 1.5) - read(x - inward.x * 1.5, y - inward.y * 1.5));
        if (step > best) [best, place] = [step, shift];
      }
      if (!Number.isNaN(place)) found.push([position, place]);
    }
    let [slope, base] = [0, 0];
    let kept = found;
    // 先用全部的點，再去掉離太遠的重算，手指或雜物擋住一段也不會歪掉。
    for (let round = 0; round < 4; round++) {
      if (kept.length < 12) return { along, inward, from, slope: 0, base: 0 };
      const mean = kept.reduce((sum, [position]) => sum + position, 0) / kept.length;
      const middle = kept.reduce((sum, [, shift]) => sum + shift, 0) / kept.length;
      const spread = kept.reduce((sum, [position]) => sum + (position - mean) ** 2, 0);
      slope = kept.reduce((sum, [position, shift]) => sum + (position - mean) * (shift - middle), 0) / spread;
      base = middle - slope * mean;
      const misses = kept.map(([position, shift]) => Math.abs(shift - base - slope * position)).sort((a, b) => a - b);
      const limit = Math.max(1, misses[Math.floor(misses.length / 2)] * 2.5);
      kept = kept.filter(([position, shift]) => Math.abs(shift - base - slope * position) <= limit);
    }
    return { along, inward, from, slope, base };
  }).map(({ along, inward, from, slope, base }): Line => {
    const x = along.x + inward.x * slope;
    const y = along.y + inward.y * slope;
    const length = Math.hypot(x, y);
    const [cos, sin] = [-y / length, x / length];
    return { cos, sin, rho: (from.x + inward.x * base) * cos + (from.y + inward.y * base) * sin };
  });
  return corners.map((corner, index) => {
    const moved = cross(sides[(index + 3) % 4], sides[index]);
    return moved && Math.hypot(moved.x - corner.x, moved.y - corner.y) < reach * 2.5 ? moved : corner;
  });
}

/** 找出照片裡的紙張或卡片；沒有把握時回傳 null，由使用者自己拉。 */
export const detectPaper = (photo: Pixels): Corners | null => findPaper(photo, Math.min) ?? findPaper(photo, Math.max);

function findPaper(photo: Pixels, pick: Pick): Corners | null {
  const small = blur(blur(shrink(photo, SEARCH_SIDE, pick), 1), 1);
  const { width, height } = small;
  const edges = findEdges(small);
  const lines = findLines(edges);
  const upright = lines.filter(({ cos, sin }) => Math.abs(cos) > Math.abs(sin));
  const flat = lines.filter(({ cos, sin }) => Math.abs(cos) <= Math.abs(sin));
  const outside = 0.04 * Math.max(width, height);
  const inside = ({ x, y }: Point) => x > -outside && y > -outside && x < width + outside && y < height + outside;
  let best: { score: number; corners: Point[] } | null = null;
  const middle = (line: Line) => (Math.abs(line.cos) > Math.abs(line.sin) ? (line.rho - (height / 2) * line.sin) / line.cos : (line.rho - (width / 2) * line.cos) / line.sin);
  for (const left of upright) {
    for (const right of upright) {
      if (middle(right) - middle(left) < width * 0.2) continue;
      for (const top of flat) {
        const topLeft = cross(left, top);
        const topRight = cross(right, top);
        if (!topLeft || !topRight || !inside(topLeft) || !inside(topRight)) continue;
        for (const bottom of flat) {
          if (middle(bottom) - middle(top) < height * 0.2) continue;
          const sides = [top, right, bottom, left];
          if (sides.filter(({ edge }) => edge).length > 1) continue;
          const bottomRight = cross(right, bottom);
          const bottomLeft = cross(left, bottom);
          if (!bottomRight || !bottomLeft || !inside(bottomRight) || !inside(bottomLeft)) continue;
          const corners = [topLeft, topRight, bottomRight, bottomLeft];
          if (!isConvex(corners)) continue;
          const area = quadArea(corners) / (width * height);
          if (area < MIN_AREA) continue;
          const seen = sides.map(({ edge }, index) => (edge ? 0.5 : support(corners[index], corners[(index + 1) % 4], small, edges)));
          if (Math.min(...seen) < 0.35) continue;
          const mean = seen.reduce((sum, value) => sum + value, 0) / 4;
          const score = mean * mean * (0.6 + 0.4 * Math.sqrt(Math.min(1, area)));
          if (mean > 0.6 && score > (best?.score ?? 0)) best = { score, corners };
        }
      }
    }
  }
  if (!best) return null;
  // 小圖只能準到幾個像素，再用大圖對準。
  const large = blur(shrink(photo, 1280, pick), 1);
  const zoom = { x: large.width / width, y: large.height / height };
  const corners = refine(best.corners.map(({ x, y }) => ({ x: (x + 0.5) * zoom.x - 0.5, y: (y + 0.5) * zoom.y - 0.5 })), large, Math.ceil(zoom.x * 3));
  const centre = { x: corners.reduce((sum, { x }) => sum + x, 0) / 4, y: corners.reduce((sum, { y }) => sum + y, 0) / 4 };
  const place = (value: number, middle: number, length: number) => Math.min(1, Math.max(0, (value + (middle - value) * INSET + 0.5) / length));
  const placed = corners.map(({ x, y }) => ({ x: place(x, centre.x, large.width), y: place(y, centre.y, large.height) }));
  return isConvex(placed) ? placed as unknown as Corners : null;
}
