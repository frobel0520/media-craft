import { decodeBatchImage, saveBatchImage } from './image-batch';
import { PHOTO_MAX_PIXELS, PHOTO_MAX_SIDE } from './photo-limits';
import { backdropPainter } from './video-backdrop';

/** 長度都是圖片短邊的百分比，不同大小的圖片套用後看起來才會一樣。 */
export interface FrameOptions {
  /** 裁成圓形；取短邊的正方形。 */
  circle: boolean;
  /** 圓形要取長邊的哪裡：0 是最上面或最左邊，100 是最下面或最右邊。 */
  focus: number;
  /** 0 是直角，50 是最圓。 */
  radius: number;
  border: number;
  borderColor: string;
  /** 圖片與外框四周留多少空間。 */
  padding: number;
  /** 補成這個比例（寬除以高），圖片不裁切；0 是不補。 */
  ratio: number;
  /** 沒有顏色是透明，兩個顏色是由左上到右下的漸層。 */
  background: readonly string[];
  /** 背景改用圖片自己的模糊畫面。這時不畫圓角、邊框與陰影。 */
  blur: boolean;
  shadow: keyof typeof SHADOWS;
  /** 輸出最長邊的上限，0 是不縮小。 */
  maxSide: number;
}

const SHADOWS = { none: 0, soft: 4, strong: 9 } as const;

export interface FrameLayout {
  width: number;
  height: number;
  /** 取原圖的哪一塊。 */
  crop: { x: number; y: number; width: number; height: number };
  /** 圖片畫在哪裡。 */
  picture: { x: number; y: number; width: number; height: number };
  radius: number;
  border: number;
  shadow: { blur: number; offset: number };
}

export function frameLayout(width: number, height: number, options: FrameOptions): FrameLayout {
  const shorter = Math.min(width, height);
  const room = options.focus / 100;
  const crop = options.circle
    ? { x: Math.round((width - shorter) * room), y: Math.round((height - shorter) * room), width: shorter, height: shorter }
    : { x: 0, y: 0, width, height };
  const blur = SHADOWS[options.shadow] / 100;
  // 陰影要有地方畫，留白不夠時自動加大，才不會被切掉一半。
  const around = Math.max(options.padding / 100, blur * 1.7) + options.border / 100;
  const [ownWidth, ownHeight] = [crop.width + 2 * around * shorter, crop.height + 2 * around * shorter];
  const { ratio } = options;
  const [fullWidth, fullHeight] = ratio ? [Math.max(ownWidth, ownHeight * ratio), Math.max(ownHeight, ownWidth / ratio)] : [ownWidth, ownHeight];
  const scale = Math.min(
    1, Math.min(options.maxSide || PHOTO_MAX_SIDE, PHOTO_MAX_SIDE) / Math.max(fullWidth, fullHeight),
    Math.sqrt(PHOTO_MAX_PIXELS / (fullWidth * fullHeight)),
  );
  const unit = shorter * scale;
  const border = options.border > 0 ? Math.max(1, Math.round((options.border / 100) * unit)) : 0;
  const inset = Math.max(border, Math.round(around * unit));
  // 沒有縮小時圖片維持原本的大小；有縮小時讓輸出剛好是選的尺寸。
  const fit = (side: number, full: number) => (scale === 1 ? side : Math.max(1, Math.round(full * scale) - 2 * inset));
  const picture = { x: inset, y: inset, width: fit(crop.width, ownWidth), height: fit(crop.height, ownHeight) };
  let [outWidth, outHeight] = [picture.width + 2 * inset, picture.height + 2 * inset];
  if (ratio) {
    outWidth = Math.max(outWidth, Math.round(fullWidth * scale));
    outHeight = Math.max(outHeight, Math.round(fullHeight * scale));
    picture.x = Math.floor((outWidth - picture.width) / 2);
    picture.y = Math.floor((outHeight - picture.height) / 2);
  }
  return {
    width: outWidth,
    height: outHeight,
    crop, picture,
    radius: options.circle ? picture.width / 2 : (options.radius / 100) * Math.min(picture.width, picture.height),
    border,
    shadow: { blur: blur * unit, offset: blur * unit * 0.4 },
  };
}

/** 圖片以外有沒有透明的地方；有的話不能存成 JPEG。 */
export function hasClearParts({ circle, radius, padding, ratio, background, blur, shadow }: FrameOptions): boolean {
  return !blur && background.length === 0 && (circle || radius > 0 || padding > 0 || ratio > 0 || shadow !== 'none');
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 圖片往外（正）或往內（負）`grow` 像素的外形。 */
function addShape(context: Context2D, { picture: { x, y, width, height }, radius }: FrameLayout, grow: number) {
  // 直角的圖片，外框也是直角。
  const corner = radius > 0 ? Math.max(0, radius + grow) : 0;
  context.roundRect(x - grow, y - grow, width + 2 * grow, height + 2 * grow, corner);
}

/** 畫在大小已經設成 `layout` 的空白畫布上。 */
export function drawFrame(context: Context2D, source: CanvasImageSource, layout: FrameLayout, options: FrameOptions): void {
  const { width, height, crop, picture, border, shadow } = layout;
  if (options.blur) {
    // 透明的地方用白底，不然會變成黑色。
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, crop.x, crop.y, crop.width, crop.height, picture.x, picture.y, picture.width, picture.height);
    backdropPainter({ kind: 'blur' }, picture, { width, height })(context);
    return;
  }
  if (options.background.length > 0) {
    const gradient = context.createLinearGradient(0, 0, width, height);
    options.background.forEach((color, index) => gradient.addColorStop(index / Math.max(1, options.background.length - 1), color));
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);
  }
  // 先畫好圖片與外框再一起加陰影，去背的圖片才會照著主體的輪廓產生陰影。
  const layer = new OffscreenCanvas(width, height);
  const top = layer.getContext('2d');
  if (!top) throw new Error('瀏覽器無法繪製圖片');
  if (border > 0) {
    // 外框往圖片底下多畫 1 像素，圓角的邊緣才不會透出一條細線。
    top.beginPath();
    addShape(top, layout, border);
    addShape(top, layout, -1);
    top.fillStyle = options.borderColor;
    top.fill('evenodd');
  }
  if (layout.radius > 0) {
    top.beginPath();
    addShape(top, layout, 0);
    top.clip();
  }
  top.imageSmoothingQuality = 'high';
  top.drawImage(source, crop.x, crop.y, crop.width, crop.height, picture.x, picture.y, picture.width, picture.height);
  context.save();
  if (shadow.blur > 0) {
    context.shadowColor = 'rgba(0, 0, 0, 0.45)';
    context.shadowBlur = shadow.blur;
    context.shadowOffsetY = shadow.offset;
  }
  context.drawImage(layer, 0, 0);
  context.restore();
}

export async function renderFrame(file: File, options: FrameOptions): Promise<File> {
  const bitmap = await decodeBatchImage(file);
  try {
    const layout = frameLayout(bitmap.width, bitmap.height, options);
    const canvas = new OffscreenCanvas(layout.width, layout.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('瀏覽器無法繪製圖片');
    drawFrame(context, bitmap, layout, options);
    return await saveBatchImage(canvas, file, 'frame', hasClearParts(options));
  } finally {
    bitmap.close();
  }
}
