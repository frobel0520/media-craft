import type { Box, Size } from './crop-box';
import { BoxFollower, type PatchReader } from './follow-box';

interface Span { startSec: number; endSec: number }

/** 從 `atSec` 這一格起，方框在哪裡。 */
interface PathPoint {
  atSec: number;
  box: Box;
  /** 看不清楚的時候，把可能的位置都遮起來。 */
  cover?: Box;
}

/** 自動跟著移動的結果；第一點以前停在第一個位置，最後一點之後停在最後的位置。 */
export interface FollowPath {
  points: readonly PathPoint[];
  /** 看不清楚的時間，要請使用者檢查。 */
  unsure: readonly Span[];
}

export interface FollowFrame { atSec: number; read: PatchReader }

/** 找不到超過這麼久就停下來。 */
const MAX_GAP_SEC = 3;
/** 這麼短的看不清楚，前後的位置幾乎一樣，不必請使用者檢查。 */
const BRIEF_SEC = 0.3;
/** 兩段看不清楚的時間離這麼近時合成一段。 */
const JOIN_SEC = 1;
/** 每一邊多遮方框的多少。跟著移動時不會每一格都剛剛好，寧可多遮。 */
const EXTRA = 0.12;
/** 看不清楚的時候，東西可能轉向或變大，再多留一些。 */
const UNSURE_EXTRA = 0.15;
/** 有多像算是看得清楚，低到多少算是很勉強。 */
const CLEAR = 0.6;
const VAGUE = 0.4;
/** 前後這段時間裡的位置一起遮；瀏覽器回報的時間可能差一格。 */
const MARGIN_SEC = 0.04;
const ROUNDING_SEC = 0.006;

function around(one: Box, two: Box): Box {
  const [x, y] = [Math.min(one.x, two.x), Math.min(one.y, two.y)];
  return { x, y, width: Math.max(one.x + one.width, two.x + two.width) - x, height: Math.max(one.y + one.height, two.y + two.height) - y };
}

/** 四邊各往外多留這個比例。 */
const grow = ({ x, y, width, height }: Box, part: number): Box => ({
  x: x - width * part, y: y - height * part, width: width * (1 + 2 * part), height: height * (1 + 2 * part),
});

const between = (one: Box, two: Box, part: number): Box => ({
  x: one.x + (two.x - one.x) * part, y: one.y + (two.y - one.y) * part,
  width: one.width + (two.width - one.width) * part, height: one.height + (two.height - one.height) * part,
});

/** 這個時間看到的是第幾點；比第一點早時是 0。 */
function indexAt(points: readonly PathPoint[], atSec: number): number {
  let [low, high] = [0, points.length - 1];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (points[middle]!.atSec <= atSec) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** 這個時間方框在哪裡。 */
export const pathBox = ({ points }: FollowPath, atSec: number): Box => points[indexAt(points, atSec + ROUNDING_SEC)]!.box;

/** 這段時間要遮的範圍：把經過的位置都包進來，再往外多遮一點。 */
export function pathArea({ points }: FollowPath, fromSec: number, toSec: number): Box {
  const last = indexAt(points, toSec + MARGIN_SEC);
  const coverOf = ({ box, cover }: PathPoint) => cover ?? box;
  let area = coverOf(points[last]!);
  for (let index = indexAt(points, fromSec - MARGIN_SEC); index < last; index++) area = around(area, coverOf(points[index]!));
  return grow(area, EXTRA);
}

/** 使用者把方框從 `from` 改成 `to`：從這一格起，後面的位置都跟著改，前面不變。 */
export function adjustPath({ points, unsure }: FollowPath, atSec: number, from: Box, to: Box): FollowPath {
  const start = indexAt(points, atSec + ROUNDING_SEC);
  const [wider, taller] = [to.width / from.width, to.height / from.height];
  const [moveX, moveY] = [to.x + to.width / 2 - from.x - from.width / 2, to.y + to.height / 2 - from.y - from.height / 2];
  const change = ({ x, y, width, height }: Box): Box => {
    const [across, down] = [width * wider, height * taller];
    return { x: x + (width - across) / 2 + moveX, y: y + (height - down) / 2 + moveY, width: across, height: down };
  };
  return {
    unsure,
    points: points.map((point, index) => (index < start ? point
      : { ...point, box: change(point.box), ...(point.cover && { cover: change(point.cover) }) })),
  };
}

/** 從中途重新跟：之前的留著，之後換成新的。 */
export function joinPath(before: FollowPath | undefined, after: FollowPath): FollowPath {
  const startSec = after.points[0]!.atSec;
  return {
    points: [...before?.points.filter(({ atSec }) => atSec < startSec) ?? [], ...after.points],
    unsure: [...before?.unsure.filter(({ endSec }) => endSec <= startSec) ?? [], ...after.unsure],
  };
}

/**
 * 從第一格的方框開始，一格一格往後找。短暫看不到時，把前後兩個位置與中間可能經過的地方一起遮住；
 * 一直找不到就停在看不到的那一刻，`lostSec` 是那個時間。中途取消時留下已經跟到的部分。
 */
export async function followFrames(frames: AsyncIterable<FollowFrame>, box: Box, size: Size, { signal, onFrame }: {
  signal: AbortSignal; onFrame: (atSec: number) => void;
}): Promise<FollowPath & { lostSec: number | null }> {
  const points: PathPoint[] = [];
  const unsure: Span[] = [];
  let follower: BoxFollower | null = null;
  let missing: number[] = [];
  /** 看不到的時候，照原本的速度可能在哪裡。 */
  let maybe = box;
  for await (const { atSec, read } of frames) {
    if (signal.aborted) break;
    if (!follower) {
      follower = new BoxFollower(read, box, size);
      points.push({ atSec, box });
      continue;
    }
    const next = follower.step(read);
    if (next.found) {
      if (missing.length) {
        const from = points.at(-1)!;
        const cover = around(maybe, grow(next.box, UNSURE_EXTRA));
        points.push(...missing.map((sec) => ({ atSec: sec, box: between(from.box, next.box, (sec - from.atSec) / (atSec - from.atSec)), cover })));
        const [startSec, last] = [missing[0]!, unsure.at(-1)];
        if (last && startSec - last.endSec < JOIN_SEC) last.endSec = atSec;
        else if (atSec - startSec >= BRIEF_SEC) unsure.push({ startSec, endSec: atSec });
        missing = [];
      }
      // 認得越勉強，位置越可能偏一點，就多留一些。
      const doubt = Math.max(0, Math.min(1, (CLEAR - next.score) / (CLEAR - VAGUE)));
      points.push({ atSec, box: next.box, ...(doubt > 0 && { cover: grow(next.box, UNSURE_EXTRA * doubt) }) });
    } else {
      maybe = around(missing.length ? maybe : points.at(-1)!.box, grow(next.box, UNSURE_EXTRA));
      missing.push(atSec);
      if (atSec - missing[0]! > MAX_GAP_SEC) break;
    }
    onFrame(atSec);
  }
  const [lostSec = null] = signal.aborted ? [] : missing;
  if (lostSec !== null) points.push({ atSec: lostSec, box: points.at(-1)!.box, cover: maybe });
  return { points, unsure, lostSec };
}

/** `draw` 把整個畫面照原本的大小畫在 (0, 0)；只取用得到的那一塊。 */
export function patchReader(context: OffscreenCanvasRenderingContext2D, draw: (context: OffscreenCanvasRenderingContext2D) => void): PatchReader {
  const { canvas } = context;
  return (area, width, height) => {
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    context.imageSmoothingQuality = 'medium';
    context.setTransform(width / area.width, 0, 0, height / area.height, -area.x * width / area.width, -area.y * height / area.height);
    draw(context);
    return context.getImageData(0, 0, width, height).data;
  };
}
