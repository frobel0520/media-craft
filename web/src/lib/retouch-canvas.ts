import { decodeImage } from './decode-image';
import { clonePixels, pushPixels, type Point } from './retouch';
import { MediaWasmEngine } from './wasm-client';
import { currentWasmUrl } from './wasm-url';

export const RETOUCH_MAX_SIDE = 2048;
export const RETOUCH_MAX_BYTES = 20 * 1024 * 1024;

let engine: Promise<MediaWasmEngine> | undefined;

interface PhotoLimits {
  bytes: number;
  pixels: number;
  side: number;
}

const EDIT_LIMITS: PhotoLimits = { bytes: RETOUCH_MAX_BYTES, pixels: 24_000_000, side: 8192 };

/** 檢查實際格式與大小後解碼；`type` 依檔案內容判斷，不看副檔名。 */
export async function readPhoto(file: File, limits = EDIT_LIMITS, wasmUrl = currentWasmUrl()): Promise<{ bitmap: ImageBitmap; type: string }> {
  if (!file.size || file.size > limits.bytes) throw new Error(`請選取 ${limits.bytes / 1024 / 1024} MB 以內的圖片`);
  engine ??= MediaWasmEngine.load(wasmUrl).catch((error) => {
    engine = undefined;
    throw error;
  });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { format, width, height } = (await engine).inspectImage(bytes);
  if (!width || !height || (format !== 'jpeg' && format !== 'png' && format !== 'webp')) {
    throw new Error('無法讀取這張圖片，請確認是 JPEG、PNG 或 WebP');
  }
  if (width * height > limits.pixels || Math.max(width, height) > limits.side) {
    throw new Error(`原圖最多 ${(limits.pixels / 10_000).toLocaleString()} 萬像素，任一邊不得超過 ${limits.side.toLocaleString()} px`);
  }
  const type = 'image/' + format;
  return { bitmap: await decodeImage(new Blob([bytes], { type })), type };
}

export const decodeRetouchImage = async (file: File) => (await readPhoto(file)).bitmap;

export function brushPoint(canvas: HTMLCanvasElement, position: Point): Point {
  const rect = canvas.getBoundingClientRect();
  return {
    x: Math.min(canvas.width - 1, Math.max(0, (position.x - rect.left) * canvas.width / rect.width)),
    y: Math.min(canvas.height - 1, Math.max(0, (position.y - rect.top) * canvas.height / rect.height)),
  };
}

type BrushAction = { movement: Point; strength: number } | { source: ImageData; delta: Point };

export function paintPixels(ctx: CanvasRenderingContext2D, center: Point, radius: number, action: BrushAction) {
  const pad = 'movement' in action ? Math.ceil(Math.max(Math.abs(action.movement.x), Math.abs(action.movement.y))) + 1 : 0;
  const margin = radius + pad;
  const left = Math.max(0, Math.floor(center.x - margin));
  const top = Math.max(0, Math.floor(center.y - margin));
  const right = Math.min(ctx.canvas.width, Math.ceil(center.x + margin + 1));
  const bottom = Math.min(ctx.canvas.height, Math.ceil(center.y + margin + 1));
  const patch = ctx.getImageData(left, top, right - left, bottom - top);
  const local = { x: center.x - left, y: center.y - top };
  if ('movement' in action) pushPixels(patch, local, action.movement, radius, action.strength);
  else clonePixels(patch, { x: left, y: top }, action.source, local, action.delta, radius);
  ctx.putImageData(patch, left, top);
}

export function dabMask(ctx: CanvasRenderingContext2D, from: Point, to: Point, radius: number) {
  ctx.strokeStyle = '#ff6f43';
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineCap = 'round';
  ctx.lineWidth = radius * 2;
  ctx.beginPath();
  if (from.x === to.x && from.y === to.y) {
    ctx.arc(to.x, to.y, radius, 0, 2 * Math.PI);
    ctx.fill();
  } else {
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  }
}
