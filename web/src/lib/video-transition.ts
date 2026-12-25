import type { Stereo } from './audio-join';

export const TRANSITIONS = [
  { id: 'none', label: '直接換到下一部' },
  { id: 'fade', label: '淡入下一部' },
  { id: 'black', label: '先變黑，再出現' },
  { id: 'push', label: '從右邊推進來' },
] as const;
export type TransitionKind = (typeof TRANSITIONS)[number]['id'];
export const TRANSITION_SECONDS = [0.5, 1, 2] as const;

export interface Transition {
  kind: TransitionKind;
  seconds: number;
}
export const NO_TRANSITION: Transition = { kind: 'none', seconds: 0 };

export interface JoinPlan {
  /** 每部在輸出的第幾秒開始。 */
  starts: number[];
  /** 每個接合處的轉場多長，比影片少一個；太短的影片會縮短。 */
  joins: number[];
  /** 前後兩部同時播放，而不是一部播完才換下一部。 */
  overlaps: boolean;
  totalSec: number;
}

/** 一部影片的頭尾各有一個轉場，所以每個最多用掉一半。 */
export function planJoins(lengths: readonly number[], { kind, seconds }: Transition): JoinPlan {
  const overlaps = kind === 'fade' || kind === 'push';
  const joins = lengths.slice(1).map((length, index) => (kind === 'none' ? 0 : Math.min(seconds, length / 2, lengths[index]! / 2)));
  let at = 0;
  const starts = lengths.map((length, index) => {
    const start = at;
    at += length - (overlaps ? joins[index] ?? 0 : 0);
    return start;
  });
  return { starts, joins, overlaps, totalSec: at };
}

/** 換到下一部換了幾成；0 是還沒開始重疊，這時不需要下一部的畫面。讀影格和繪圖都看這個，才不會因為小數誤差而判斷不同。 */
export function overlapShown({ starts, joins, overlaps }: JoinPlan, lengths: readonly number[], index: number, atSec: number): number {
  const join = joins[index] ?? 0;
  if (!overlaps || join === 0) return 0;
  return Math.max(0, Math.min(1, 1 - (starts[index]! + lengths[index]! - atSec) / join));
}

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
/** 把一部影片目前的畫面畫滿整張畫布，不留透明的地方。 */
export type PaintClip = (context: Context, index: number) => void;

/**
 * 畫出第 `index` 部播到 `atSec`（輸出的時間）時的畫面，包含和前後一部之間的轉場。
 * 轉場中的那一部先畫在 `scratch`，再整張疊上去；直接半透明地畫，黑邊會疊兩次而變暗。
 */
export function paintScene(
  context: Context, scratch: Context, plan: JoinPlan, lengths: readonly number[], kind: TransitionKind, index: number, atSec: number, paint: PaintClip,
): void {
  const { width, height } = context.canvas;
  const lay = (each: number, shift: number) => {
    paint(scratch, each);
    context.drawImage(scratch.canvas, shift, 0);
  };
  const shown = overlapShown(plan, lengths, index, atSec);
  if (shown > 0) {
    if (kind === 'push') {
      // 起步和停下都慢一點，看起來才不生硬。
      const moved = Math.round(shown * shown * (3 - 2 * shown) * width);
      lay(index, -moved);
      lay(index + 1, width - moved);
      return;
    }
    paint(context, index);
    context.globalAlpha = shown;
    lay(index + 1, 0);
    context.globalAlpha = 1;
    return;
  }
  paint(context, index);
  if (plan.overlaps) return;
  // 前一部用一半的時間變黑，後一部用一半的時間出現。
  const inside = atSec - plan.starts[index]!;
  const left = lengths[index]! - inside;
  const [before, after] = [plan.joins[index - 1] ?? 0, plan.joins[index] ?? 0];
  const light = Math.max(0, Math.min(1, before ? inside / (before / 2) : 1, after ? left / (after / 2) : 1));
  if (light === 1) return;
  context.globalAlpha = 1 - light;
  context.fillStyle = '#000000';
  context.fillRect(0, 0, width, height);
  context.globalAlpha = 1;
}

/** 讓前後兩部的聲音跟著轉場：重疊的地方一邊變小、一邊變大；經過黑畫面時先變小再變大。 */
export class SoundBlender {
  private frames = 0;
  private fadeIn = 0;
  private fadeOut = 0;
  private at = 0;
  /** 上一部結尾還沒輸出的聲音，等下一部的開頭一起輸出。 */
  private tail: Stereo | null = null;
  private nextTail: Stereo | null = null;

  constructor(private readonly overlaps: boolean) {}

  /** 開始一部，總長 `frames` 格；`fadeIn` 與 `fadeOut` 是頭尾各有幾格在轉場。 */
  begin(frames: number, fadeIn: number, fadeOut: number): void {
    [this.frames, this.fadeIn, this.fadeOut, this.at] = [frames, fadeIn, fadeOut, 0];
    this.tail = this.nextTail;
    this.nextTail = this.overlaps && fadeOut > 0 ? [new Float32Array(fadeOut), new Float32Array(fadeOut)] : null;
  }

  *push(piece: Stereo): Generator<Stereo> {
    const { at, frames, fadeIn, fadeOut, tail, nextTail } = this;
    const { length } = piece[0];
    const tailFrom = nextTail ? frames - fadeOut : Infinity;
    const blended = piece.map((plane, channel) => plane.map((value, index) => {
      const frame = at + index;
      // 兩邊的音量加起來剛好是 1，不會破音。
      const level = Math.min(1, fadeIn ? (frame + 0.5) / fadeIn : 1, fadeOut ? (frames - frame - 0.5) / fadeOut : 1);
      const sound = value * level + (tail && frame < fadeIn ? tail[channel]![frame]! : 0);
      if (frame >= tailFrom) nextTail![channel]![frame - tailFrom] = sound;
      return sound;
    })) as Stereo;
    this.at += length;
    const ready = Math.min(length, tailFrom - at);
    if (ready > 0) yield ready === length ? blended : [blended[0].subarray(0, ready), blended[1].subarray(0, ready)];
  }
}
