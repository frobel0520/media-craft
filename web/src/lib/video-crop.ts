import { largestBox, moveBox, type Box, type Size } from './crop-box';
import type { VideoRotation } from './video-compress';

export const VIDEO_CROP_PRESETS = [
  { id: '9:16', label: '9:16 直式', ratio: 9 / 16 },
  { id: '4:5', label: '4:5 直式', ratio: 4 / 5 },
  { id: '1:1', label: '1:1 正方形', ratio: 1 },
  { id: '16:9', label: '16:9 橫式', ratio: 16 / 9 },
  { id: 'free', label: '自由調整', ratio: null },
] as const;
export type VideoCropId = (typeof VIDEO_CROP_PRESETS)[number]['id'];

/** 範圍以轉好方向之後的畫面為準，單位是影片的像素。 */
export interface VideoCrop {
  id: VideoCropId;
  box: Box;
}

export const cropRatio = (id: VideoCropId) => VIDEO_CROP_PRESETS.find((preset) => preset.id === id)!.ratio;

/** 轉好方向之後的畫面大小。 */
export const turnedSize = ({ width, height }: Size, rotation: VideoRotation): Size =>
  (rotation % 180 === 0 ? { width, height } : { width: height, height: width });

const centerOf = ({ x, y, width, height }: Box) => ({ x: x + width / 2, y: y + height / 2 });

/** 選了比例：在目前的中心放最大的範圍。自由調整：從目前的範圍開始，沒有的話留一圈邊，才看得出可以拖曳。 */
export function chooseCrop(id: VideoCropId, frame: Size, current: VideoCrop | null): VideoCrop {
  const ratio = cropRatio(id);
  if (!ratio) {
    const inset = { x: frame.width * 0.1, y: frame.height * 0.1, width: frame.width * 0.8, height: frame.height * 0.8 };
    return { id, box: current?.box ?? inset };
  }
  const largest = largestBox(ratio, frame);
  const center = current ? centerOf(current.box) : { x: frame.width / 2, y: frame.height / 2 };
  return { id, box: moveBox(largest, center.x - largest.width / 2, center.y - largest.height / 2, frame) };
}

/** 影片往右轉幾個 90 度，範圍跟著轉；固定比例時維持原本的比例。`frame` 是轉之前的畫面。 */
export function turnCrop({ id, box }: VideoCrop, frame: Size, times: number): VideoCrop {
  for (let turn = 0; turn < times; turn++) {
    box = { x: frame.height - box.y - box.height, y: box.x, width: box.height, height: box.width };
    frame = turnedSize(frame, 90);
  }
  return cropRatio(id) ? chooseCrop(id, frame, { id, box }) : { id, box };
}

/** 影片翻轉，範圍跟著內容到另一邊。 */
export function mirrorCrop({ id, box }: VideoCrop, frame: Size, direction: 'x' | 'y'): VideoCrop {
  return {
    id,
    box: direction === 'x' ? { ...box, x: frame.width - box.x - box.width } : { ...box, y: frame.height - box.y - box.height },
  };
}

const even = (value: number, limit: number) => Math.max(2, Math.min(Math.floor(limit / 2) * 2, Math.round(value / 2) * 2));

/** 實際裁切的範圍：影片編碼的寬高要是偶數。選了整個畫面等於沒有裁切，回傳 null。 */
export function exactCrop(crop: VideoCrop | null, frame: Size): Box | null {
  if (!crop || !frame.width || !frame.height) return null;
  const width = even(crop.box.width, frame.width);
  const height = even(crop.box.height, frame.height);
  if (frame.width - width < 2 && frame.height - height < 2) return null;
  const { x, y } = moveBox({ ...crop.box, width, height }, Math.round(crop.box.x), Math.round(crop.box.y), frame);
  return { x, y, width, height };
}
