import { decodeImage } from './decode-image';
import { errorMessage } from './error-message';
import type { GifEdit } from './gif-edit';
import type { GifInfo } from './gif-target';
import { UPRIGHT } from './turn';
import type { MediaWasmEngine } from './wasm-client';

export const GIF_BUILD_MAX_FILES = 100;
export const GIF_BUILD_MAX_BYTES = 200 * 1024 * 1024;
export const GIF_BUILD_MAX_SIDE = 1600;
/** 圖片張數 × 尺寸的上限，超過時檔案會大到不實用，也可能用光記憶體。 */
const MAX_IMAGE_PIXELS = 100_000_000;
/** 加上 GIF 的每一格。GIF 前後兩格大多相同，只存有變的地方，可以放寬。 */
const MAX_PIXELS = 300_000_000;
const WHOLE_GIF: GifEdit = { area: null, turn: UPRIGHT, frames: null, order: 'forward', speed: 1, layers: [] };

export interface GifBuildOptions {
  /** 最長邊；長寬比例以第一個檔案為準，不放大。 */
  side: number;
  /** 比例和第一個不同時：完整放入並留邊，或填滿並裁掉超出的部分。 */
  fit: 'contain' | 'cover';
  /** 留邊與透明處的顏色；null 代表保持透明。 */
  background: string | null;
  /** 用細點混色，照片的漸層才不會出現色塊。 */
  dither: boolean;
  repeat: boolean;
}

/** 圖片停留 `seconds`；`gif` 整段接進去，每一格維持原本的時間。 */
export type GifFrameSource = { file: File; seconds: number } | { file: File; gif: GifInfo };

export const isGif = (file: File) => file.type === 'image/gif' || /\.gif$/i.test(file.name);

export function gifCanvasSize(width: number, height: number, side: number): { width: number; height: number } {
  const scale = Math.min(1, side / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** 圖片置中後畫在畫布上的位置；填滿時會超出畫布。 */
export function placeImage(
  image: { width: number; height: number }, canvas: { width: number; height: number }, fit: GifBuildOptions['fit'],
): { x: number; y: number; width: number; height: number } {
  const ratios = [canvas.width / image.width, canvas.height / image.height];
  const scale = fit === 'cover' ? Math.max(...ratios) : Math.min(...ratios);
  const [width, height] = [Math.round(image.width * scale), Math.round(image.height * scale)];
  return { x: Math.round((canvas.width - width) / 2), y: Math.round((canvas.height - height) / 2), width, height };
}

/** 一次只解碼一張，張數多也不會用光記憶體。`onFrame` 收到完成了幾格。在 Worker 裡執行。 */
export async function buildGif(
  engine: MediaWasmEngine, sources: GifFrameSource[], options: GifBuildOptions, onFrame: (done: number) => void,
): Promise<{ bytes: Uint8Array; info: GifInfo }> {
  const images = sources.filter((source) => 'seconds' in source).length;
  const total = sources.reduce((sum, source) => sum + ('gif' in source ? source.gif.frames : 1), 0);
  let context: OffscreenCanvasRenderingContext2D | null = null;
  let frames = 0;
  let durationMs = 0;
  let tooLarge = false;

  function begin(first: { width: number; height: number }) {
    const { width, height } = gifCanvasSize(first.width, first.height, options.side);
    tooLarge = width * height * images > MAX_IMAGE_PIXELS || width * height * total > MAX_PIXELS;
    if (tooLarge) return;
    context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('瀏覽器無法繪製圖片');
    context.imageSmoothingQuality = 'high';
    engine.beginGif(width, height, { ...options, plays: options.repeat ? 0 : 1 });
  }

  function add(image: ImageBitmap | OffscreenCanvas, delay: number) {
    if (!context) begin(image);
    if (!context) return;
    const { canvas } = context;
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (options.background !== null) {
      context.fillStyle = options.background;
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    const { x, y, width, height } = placeImage(image, canvas, options.fit);
    context.drawImage(image, x, y, width, height);
    engine.addGifFrame(new Uint8Array(context.getImageData(0, 0, canvas.width, canvas.height).data.buffer), delay);
    durationMs += delay * 10;
    onFrame(++frames);
  }

  for (const source of sources) {
    try {
      if ('gif' in source) {
        const page = new OffscreenCanvas(source.gif.width, source.gif.height);
        const bytes = new Uint8Array(await source.file.arrayBuffer());
        for (const { pixels, delay } of engine.gifFrames(bytes, WHOLE_GIF)) {
          page.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer), page.width), 0, 0);
          add(page, delay);
          if (tooLarge) break;
        }
      } else {
        const bitmap = await decodeImage(source.file);
        try {
          add(bitmap, Math.max(2, Math.round(source.seconds * 100)));
        } finally {
          bitmap.close();
        }
      }
    } catch (failure) {
      throw new Error(`${source.file.name}：${errorMessage(failure, '無法讀取圖片')}`);
    }
    if (tooLarge) throw new Error('畫面數量與尺寸合計太大，請縮小尺寸或減少檔案');
  }
  if (!context) throw new Error('請先加入圖片');
  const { width, height } = (context as OffscreenCanvasRenderingContext2D).canvas;
  return { bytes: engine.finishGif(), info: { width, height, frames, durationMs } };
}
