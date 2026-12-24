import { largestBox, type Box, type Size } from './crop-box';
import { cropRatio, type VideoCropId } from './video-crop';

/** 保留整個畫面、補成指定比例時，空出來的地方放什麼。 */
export type VideoBackdrop = { kind: 'blur' } | { kind: 'color'; color: string };

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const even = (value: number) => Math.round(value / 2) * 2;

/** 剛好放得下整個畫面的範圍，單位是影片的像素，超出畫面的部分座標是負的。比例本來就相同時回傳 null。 */
export function paddedArea(id: VideoCropId, frame: Size): Box | null {
  const ratio = cropRatio(id);
  if (!ratio || !frame.width || !frame.height) return null;
  const width = even(Math.max(frame.width, frame.height * ratio));
  const height = even(Math.max(frame.height, frame.width / ratio));
  if (width - frame.width < 2 && height - frame.height < 2) return null;
  return { x: (frame.width - width) / 2, y: (frame.height - height) / 2, width, height };
}

/** 模糊時先縮到長邊剩這麼多像素，細節就不見了。 */
const BLUR_SIDE = 36;
/** 背景暗一點，主要的畫面才明顯。 */
const DIM = 'rgba(0, 0, 0, 0.18)';

/** 每次剛好縮小一半，直到夠小；再每次放大一倍，邊緣才會平滑，看不出格子。 */
function blurSteps({ width, height }: Size): Size[] {
  const down: Size[] = [];
  for (let scale = 1; ; scale /= 2) {
    const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
    if (scale < 1) down.push(size);
    if (Math.max(size.width, size.height) <= BLUR_SIDE) return [...down, ...down.slice(0, -1).reverse().slice(0, 3)];
  }
}

/**
 * 把畫面以外的地方補滿。`region` 是整個畫面在輸出裡的位置；`context` 上要先畫好這一格，
 * 調色與打碼也要先做，模糊的背景才不會露出遮住的內容。
 */
export function backdropPainter(backdrop: VideoBackdrop, region: Box, output: Size): (context: Context2D) => void {
  // 畫面的邊緣可能不是整數，不完整的那一排像素由背景蓋過。
  const [left, top] = [Math.ceil(region.x - 0.01), Math.ceil(region.y - 0.01)];
  const [right, bottom] = [Math.floor(region.x + region.width + 0.01), Math.floor(region.y + region.height + 0.01)];
  const outside = [
    [0, 0, output.width, top], [0, bottom, output.width, output.height - bottom],
    [0, top, left, bottom - top], [right, top, output.width - right, bottom - top],
  ].filter(([, , width, height]) => width! > 0 && height! > 0) as [number, number, number, number][];
  if (backdrop.kind === 'color') {
    return (context) => {
      context.fillStyle = backdrop.color;
      for (const part of outside) context.fillRect(...part);
    };
  }
  const middle = largestBox(output.width / output.height, { width: right - left, height: bottom - top });
  const canvases = blurSteps(middle).map(({ width, height }) => {
    const context = new OffscreenCanvas(width, height).getContext('2d', { alpha: false })!;
    context.imageSmoothingQuality = 'low';
    return context;
  });
  return (context) => {
    let from: { image: CanvasImageSource; box: Box } = { image: context.canvas, box: { ...middle, x: left + middle.x, y: top + middle.y } };
    for (const step of canvases) {
      const { width, height } = step.canvas;
      const { x, y, width: across, height: down } = from.box;
      step.drawImage(from.image, x, y, across, down, 0, 0, width, height);
      from = { image: step.canvas, box: { x: 0, y: 0, width, height } };
    }
    context.save();
    context.beginPath();
    for (const part of outside) context.rect(...part);
    context.clip();
    context.imageSmoothingQuality = 'low';
    context.drawImage(from.image, 0, 0, output.width, output.height);
    context.fillStyle = DIM;
    for (const part of outside) context.fillRect(...part);
    context.restore();
  };
}
