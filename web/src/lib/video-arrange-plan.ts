import type { PlayOrder } from './play-order';

/** 影片播放的順序與次數。 */
export interface Arrangement {
  order: PlayOrder;
  times: number;
}

/** 聲音要整段放在記憶體裡，倒轉也要花不少時間。 */
export const ARRANGE_MAX_SEC = 300;
export const ARRANGE_MAX_BYTES = 1.5 * 1024 ** 3;

export const isArranged = ({ order, times }: Arrangement) => order !== 'forward' || times > 1;

/** 輸出是片段的幾倍長。 */
export const lengthScale = ({ order, times }: Arrangement) => (order === 'both' ? 2 : 1) * times;

/** 同時放在記憶體裡的畫面，合計大約不超過這麼多。 */
const HELD_BYTES = 256 * 1024 * 1024;

/** 一次倒轉幾格。解碼只能往前走，所以每一批都從前一個完整影格解起，解完再倒著送出。 */
export const batchSize = (width: number, height: number) => Math.max(4, Math.min(120, Math.floor(HELD_BYTES / (width * height * 4))));

/**
 * 每一批平均要從半段之前解起。重複解碼的量在幾倍以內，直接倒轉比先轉一次快，畫質也比較好。
 * `gap` 是最長隔幾格才有一張完整影格。
 */
export const isQuickToReverse = (gap: number, width: number, height: number) => gap / 2 <= batchSize(width, height) * 4;

/** 由後往前分批；每一批是 `[第一格, 最後一格的下一格]`。 */
export function reverseBatches(from: number, to: number, size: number): Array<[start: number, end: number]> {
  const batches: Array<[number, number]> = [];
  for (let end = to; end > from; end -= size) batches.push([Math.max(from, end - size), end]);
  return batches;
}

/** 一輪裡依序播放的聲音片段（秒）。 */
export interface SoundPiece {
  from: number;
  to: number;
  backward: boolean;
}

/** 聲音要和畫面一樣長：來回播時，倒回來的那一段不重複頭尾兩格。 */
export function soundPieces(order: PlayOrder, times: readonly number[], end: number): SoundPiece[] {
  const start = times[0]!;
  const forward = { from: 0, to: end - start, backward: false };
  if (order === 'forward') return [forward];
  if (order === 'backward') return [{ ...forward, backward: true }];
  return times.length > 2 ? [forward, { from: times[1]! - start, to: times.at(-1)! - start, backward: true }] : [forward];
}
