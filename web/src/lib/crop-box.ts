import type { CropPresetId, CropRatio, CropSelection } from '../types';

export interface Size {
  width: number;
  height: number;
}

/** 以圖片像素表示的範圍；拖曳途中可以有小數。 */
export interface Box extends Size {
  x: number;
  y: number;
}

export interface CropPreset {
  id: CropPresetId;
  label: string;
  /** null 是不限制；source 是跟原圖一樣。 */
  ratio: number | 'source' | null;
  /** 證件照要固定的輸出尺寸（300 dpi）。 */
  output?: Size;
}

const idPhoto = (id: CropPresetId, label: string, width: number, height: number): CropPreset =>
  ({ id, label, ratio: width / height, output: { width, height } });

export const CROP_PRESETS: readonly CropPreset[] = [
  { id: 'free', label: '自由調整', ratio: null },
  { id: 'source', label: '原圖比例', ratio: 'source' },
  { id: '1:1', label: '1:1 正方形', ratio: 1 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '3:4', label: '3:4 直式', ratio: 3 / 4 },
  { id: '3:2', label: '3:2', ratio: 3 / 2 },
  { id: '2:3', label: '2:3 直式', ratio: 2 / 3 },
  { id: '16:9', label: '16:9 寬螢幕', ratio: 16 / 9 },
  { id: '9:16', label: '9:16 直式', ratio: 9 / 16 },
  idPhoto('id-2in', '2 吋證件照（3.5 × 4.5 公分）', 413, 531),
  idPhoto('id-1in', '1 吋證件照（2.8 × 3.5 公分）', 331, 413),
  idPhoto('id-us', '美國簽證（5 × 5 公分）', 600, 600),
];

export function getCropPreset(id: CropPresetId): CropPreset {
  return CROP_PRESETS.find((preset) => preset.id === id)!;
}

/** 裁切比例的數值；自由調整時為 null。 */
export function presetRatio(id: CropPresetId, image: Size): number | null {
  const { ratio } = getCropPreset(id);
  return ratio === 'source' ? image.width / image.height : ratio;
}

/** 小於這個大小很難再拖曳，也幾乎沒有內容。 */
const MIN_SIDE = 16;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** 選取範圍最小的寬度；有比例時，高度也不能小於下限。 */
export function minWidth(image: Size, ratio: number | null): number {
  const floor = Math.min(MIN_SIDE, image.width, image.height);
  return ratio ? Math.min(floor * Math.max(1, ratio), image.width, image.height * ratio) : floor;
}

export function minHeight(image: Size, ratio: number | null): number {
  return ratio ? minWidth(image, ratio) / ratio : minWidth(image, null);
}

export function moveBox(box: Box, x: number, y: number, image: Size): Box {
  return { ...box, x: clamp(x, 0, image.width - box.width), y: clamp(y, 0, image.height - box.height) };
}

/** 換成指定比例：中心與面積盡量不變，放不下時才縮小。 */
export function reshapeBox(box: Box, ratio: number, image: Size): Box {
  const width = Math.min(Math.sqrt(box.width * box.height * ratio), image.width, image.height * ratio);
  const height = width / ratio;
  return moveBox({ x: 0, y: 0, width, height }, box.x + (box.width - width) / 2, box.y + (box.height - height) / 2, image);
}

/** 圖片裡指定比例的最大範圍，置中。 */
export function largestBox(ratio: number, image: Size): Box {
  return reshapeBox({ x: 0, y: 0, ...image }, ratio, image);
}

/** 正在拖曳哪一邊：-1 是左或上，1 是右或下，0 是這個方向不動。 */
export interface Handle {
  dx: -1 | 0 | 1;
  dy: -1 | 0 | 1;
}

/** 把拖曳的角或邊移到 (x, y)，對面的角或邊固定不動。 */
export function resizeBox(box: Box, { dx, dy }: Handle, x: number, y: number, image: Size, ratio: number | null): Box {
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const roomX = dx < 0 ? right : image.width - box.x;
  const roomY = dy < 0 ? bottom : image.height - box.y;
  const wantX = dx < 0 ? right - x : x - box.x;
  const wantY = dy < 0 ? bottom - y : y - box.y;

  let width = dx === 0 ? box.width : clamp(wantX, minWidth(image, null), roomX);
  let height = dy === 0 ? box.height : clamp(wantY, minHeight(image, null), roomY);
  if (ratio) {
    // 只有四個角可以拖曳：取寬與高裡要求較大的，再限制在圖片內。
    width = clamp(Math.max(wantX, wantY * ratio), Math.min(minWidth(image, ratio), roomX, roomY * ratio), Math.min(roomX, roomY * ratio));
    height = width / ratio;
  }
  return { x: dx < 0 ? right - width : box.x, y: dy < 0 ? bottom - height : box.y, width, height };
}

/** 轉成像素整數；寬高至少 1，而且不超出圖片。 */
export function roundBox(box: Box, image: Size): Box {
  const x = clamp(Math.round(box.x), 0, image.width - 1);
  const y = clamp(Math.round(box.y), 0, image.height - 1);
  return {
    x,
    y,
    width: clamp(Math.round(box.width), 1, image.width - x),
    height: clamp(Math.round(box.height), 1, image.height - y),
  };
}

/** 存成比例，同一個選取才能用在畫成不同大小的 SVG，或其他相同尺寸的圖片。 */
export function toSelection(box: Box, image: Size, preset: CropPresetId, angle = 0): CropSelection {
  return {
    angle,
    x: box.x / image.width,
    y: box.y / image.height,
    width: box.width / image.width,
    height: box.height / image.height,
    preset,
  };
}

export function fromSelection(selection: Omit<CropSelection, 'angle' | 'preset'>, image: Size): Box {
  return {
    x: selection.x * image.width,
    y: selection.y * image.height,
    width: selection.width * image.width,
    height: selection.height * image.height,
  };
}

/** 選了整張圖而且沒有指定輸出尺寸，等於沒有裁切。 */
export function isWholeImage({ x, y, width, height }: Box, image: Size, preset: CropPresetId): boolean {
  return x === 0 && y === 0 && width === image.width && height === image.height && !getCropPreset(preset).output;
}

/** 打開裁切時的起點：上次的選取，或目前設定的置中裁切。 */
export function initialPreset(selection: CropSelection | null, ratio: CropRatio): CropPresetId {
  return selection?.preset ?? (ratio === 'original' ? 'free' : ratio);
}

/** 留下的範圍要填滿輸出時，整格要畫在哪裡、畫多大。 */
export function wholeFrame(frame: Size, crop: Box | null, output: Size): Box {
  if (!crop) return { x: 0, y: 0, ...output };
  const [scaleX, scaleY] = [output.width / crop.width, output.height / crop.height];
  return { x: 0 - crop.x * scaleX, y: 0 - crop.y * scaleY, width: frame.width * scaleX, height: frame.height * scaleY };
}
