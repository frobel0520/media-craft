import type { Box, Size } from './crop-box';
import { adjustPath, pathArea, pathBox, type FollowPath } from './follow-path';
import { mosaicCell, type RedactFill } from './redact';
import type { Turn } from './turn';
import type { VideoTransform } from './video-compress';
import { mirrorCrop, turnCrop, turnedSize, type VideoCrop } from './video-crop';

/** 影片裡遮住的一處。位置以原本的畫面為準，旋轉、翻轉或裁切之後仍然蓋在同樣的內容上；時間以原本的影片為準。 */
export interface VideoRedaction {
  id: number;
  box: Box;
  fill: RedactFill;
  startSec: number;
  /** 遮到最後時是 Infinity。 */
  endSec: number;
  /** 自動跟著移動時每一格的位置；有的時候不看 `box`。 */
  path?: FollowPath;
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 輸出時前後各多遮一點。瀏覽器回報的時間和畫面可能差一兩格，寧可多遮，也不能露出來。 */
const MARGIN_SEC = 0.1;
/** 秒數取到小數兩位，和播放器回報的時間會差一點點。 */
const ROUNDING_SEC = 0.006;

/** 輸出時，這段時間出現的畫面要不要遮；只要有一部分在範圍裡就要。 */
export const hiddenDuring = ({ startSec, endSec }: VideoRedaction, fromSec: number, toSec: number) =>
  startSec < toSec + MARGIN_SEC && endSec > fromSec - MARGIN_SEC;

/**
 * 預覽停在這個時間時要不要顯示。照設定的時間，換位置的那一刻才不會前後兩個方框都在。
 * 知道這一格什麼時候結束時，只要有一部分在時間內就顯示。
 */
export const shownAt = ({ startSec, endSec }: Pick<VideoRedaction, 'startSec' | 'endSec'>, atSec: number, frameEnd = atSec) =>
  startSec < Math.max(atSec + ROUNDING_SEC, frameEnd - ROUNDING_SEC) && endSec > atSec + ROUNDING_SEC;

/** 這個時間方框在哪裡。 */
export const boxAt = ({ box, path }: VideoRedaction, atSec: number): Box => (path ? pathBox(path, atSec) : box);

/** 在這個時間把方框改到 `box`；會跟著移動的，從這一格起一起改。 */
export const withBox = (item: VideoRedaction, atSec: number, box: Box): VideoRedaction =>
  (item.path ? { ...item, path: adjustPath(item.path, atSec, pathBox(item.path, atSec), box) } : { ...item, box });

/** 馬賽克每格多大。會變大變小的照最大的算，格子才不會忽大忽小。 */
export function cellFor({ id, box, path, fill }: VideoRedaction): number {
  if (fill.kind !== 'mosaic') return 0;
  const largest = path ? path.points.reduce((most, point) => (point.box.width > most.width ? point.box : most), path.points[0]!.box) : box;
  return mosaicCell({ id, fill, shape: 'box', box: largest }, fill.level);
}

const asCrop = (box: Box): VideoCrop => ({ id: 'free', box });

/** 原本畫面上的範圍，轉好方向之後在哪裡。先翻轉再旋轉，和畫影片時一樣。 */
export function toTurned(box: Box, source: Size, { rotation, flipH, flipV }: Turn): Box {
  let crop = asCrop(box);
  if (flipH) crop = mirrorCrop(crop, source, 'x');
  if (flipV) crop = mirrorCrop(crop, source, 'y');
  return turnCrop(crop, source, rotation / 90).box;
}

/** `toTurned` 的反向。 */
export function fromTurned(box: Box, source: Size, { rotation, flipH, flipV }: Turn): Box {
  let crop = turnCrop(asCrop(box), turnedSize(source, rotation), ((360 - rotation) % 360) / 90);
  if (flipV) crop = mirrorCrop(crop, source, 'y');
  if (flipH) crop = mirrorCrop(crop, source, 'x');
  return crop.box;
}

/**
 * 把一塊畫面換成馬賽克。每次剛好縮小一半，每格才是真正的平均顏色；一次縮到底，有些瀏覽器只會取到幾個像素。
 * 全部用畫的，不讀回像素，每一格影片都做也夠快。
 */
function mosaicPainter(cell: number): (context: Context2D, area: Box) => void {
  let shape = '';
  let steps: Array<{ canvas: OffscreenCanvas; context: OffscreenCanvasRenderingContext2D }> = [];
  return (context, { x, y, width, height }) => {
    const columns = Math.max(1, Math.floor(width / cell));
    const rows = Math.max(1, Math.floor(height / cell));
    const halvings = Math.max(0, Math.floor(Math.log2(Math.min(width / columns, height / rows))));
    // 跟著移動時大小會慢慢變，格數變了才重做。
    if (shape !== (shape = [columns, rows, halvings].join())) {
      steps = Array.from({ length: halvings + 1 }, (_, index) => {
        const canvas = new OffscreenCanvas(columns << (halvings - index), rows << (halvings - index));
        const smaller = canvas.getContext('2d')!;
        smaller.imageSmoothingQuality = 'low';
        return { canvas, context: smaller };
      });
    }
    // GIF 會有透明的地方，每次都要先清掉上一格的內容。
    for (const { canvas, context: step } of steps) step.clearRect(0, 0, canvas.width, canvas.height);
    steps[0].context.drawImage(context.canvas, x, y, width, height, 0, 0, steps[0].canvas.width, steps[0].canvas.height);
    for (let index = 1; index < steps.length; index++) {
      const { canvas, context: smaller } = steps[index];
      smaller.drawImage(steps[index - 1].canvas, 0, 0, canvas.width, canvas.height);
    }
    const last = steps[halvings].canvas;
    context.save();
    context.imageSmoothingEnabled = false;
    context.clearRect(x, y, width, height);
    context.drawImage(last, 0, 0, last.width, last.height, x, y, width, height);
    context.restore();
  };
}

/** 遮住的範圍在輸出的哪裡，完全被裁掉時是 null。`kept` 是留下的範圍；往外取整數像素，邊緣才不會露出原本的內容。 */
export function coveredArea(box: Box, kept: Box, output: Size): Box | null {
  const [scaleX, scaleY] = [output.width / kept.width, output.height / kept.height];
  const x = Math.max(0, Math.floor((box.x - kept.x) * scaleX));
  const y = Math.max(0, Math.floor((box.y - kept.y) * scaleY));
  const width = Math.min(output.width, Math.ceil((box.x + box.width - kept.x) * scaleX)) - x;
  const height = Math.min(output.height, Math.ceil((box.y + box.height - kept.y) * scaleY)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

interface RedactSpot {
  item: VideoRedaction;
  /** 這段時間遮住的範圍，單位是輸出的像素；移到畫面外時是 null。 */
  areaDuring: (fromSec: number, toSec: number) => Box | null;
  /** 遮住這個範圍；`context` 上要先畫好這一格。 */
  draw: (context: Context2D, area: Box) => void;
}

/** 每一處在輸出的畫面上怎麼遮，完全被裁掉的不算。`source` 是原本畫面的大小，`output` 是輸出的大小。 */
export function redactSpots(items: readonly VideoRedaction[], source: Size, transform: VideoTransform, output: Size): RedactSpot[] {
  const frame = turnedSize(source, transform.rotation);
  const kept = transform.crop ?? { x: 0, y: 0, ...frame };
  const [scaleX, scaleY] = [output.width / kept.width, output.height / kept.height];
  return items.flatMap((item) => {
    const { fill, path } = item;
    const areaOf = (box: Box) => coveredArea(toTurned(box, source, transform), kept, output);
    const fixed = path ? null : areaOf(item.box);
    if (!path && !fixed) return [];
    const draw = fill.kind === 'mosaic'
      ? mosaicPainter(cellFor(item) * Math.min(scaleX, scaleY))
      : (context: Context2D, area: Box) => {
        context.fillStyle = fill.color;
        context.fillRect(area.x, area.y, area.width, area.height);
      };
    return [{ item, areaDuring: (fromSec, toSec) => (path ? areaOf(pathArea(path, fromSec, toSec)) : fixed), draw }];
  });
}
