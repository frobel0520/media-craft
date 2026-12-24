import type { Size } from './crop-box';
import { chooseCrop, mirrorCrop, turnCrop, turnedSize, type VideoCrop } from './video-crop';
import type { VideoRotation } from './video-compress';

/** 畫面的方向：先翻轉再往右旋轉。 */
export interface Turn {
  rotation: VideoRotation;
  flipH: boolean;
  flipV: boolean;
}

export const UPRIGHT: Turn = { rotation: 0, flipH: false, flipV: false };

export const isTurned = ({ rotation, flipH, flipV }: Turn) => rotation !== 0 || flipH || flipV;

/** 畫面上看到的左右與上下是否對調。轉成直的之後，原本的左右對調看起來是上下對調。 */
export const mirrored = ({ rotation, flipH, flipV }: Turn) =>
  (rotation % 180 === 0 ? { x: flipH, y: flipV } : { x: flipV, y: flipH });

/** 方向與裁切範圍；範圍跟著內容移動。 */
export interface TurnedCrop {
  turn: Turn;
  crop: VideoCrop | null;
}

/** 往右轉幾個 90 度。`source` 是原本畫面的大小。 */
export function rotateBy({ turn, crop }: TurnedCrop, source: Size, times: 1 | 3): TurnedCrop {
  return {
    turn: { ...turn, rotation: ((turn.rotation + 90 * times) % 360) as VideoRotation },
    crop: crop && turnCrop(crop, turnedSize(source, turn.rotation), times),
  };
}

/** 把看到的畫面左右（x）或上下（y）對調。 */
export function flipOver({ turn, crop }: TurnedCrop, source: Size, axis: 'x' | 'y'): TurnedCrop {
  const side = (axis === 'x') === (turn.rotation % 180 === 0) ? 'flipH' : 'flipV';
  return { turn: { ...turn, [side]: !turn[side] }, crop: crop && mirrorCrop(crop, turnedSize(source, turn.rotation), axis) };
}

/** 回到原本的方向；固定比例的範圍回到中間。 */
export const resetTurn = ({ crop }: TurnedCrop, source: Size): TurnedCrop => ({ turn: UPRIGHT, crop: crop && chooseCrop(crop.id, source, null) });

export function describeTurn(turn: Turn): string {
  const { x, y } = mirrored(turn);
  return [turn.rotation && `旋轉 ${turn.rotation}°`, x && '水平翻轉', y && '垂直翻轉'].filter(Boolean).join(' · ') || '維持原始方向';
}
