import { clonePixels, pushPixels, type Point } from './retouch';
import { MediaWasmEngine } from './wasm-client';

export const RETOUCH_MAX_SIDE = 2048;
export const RETOUCH_MAX_BYTES = 20 * 1024 * 1024;

let engine: Promise<MediaWasmEngine> | undefined;

export async function decodeRetouchImage(file: File) {
  if (!file.size || file.size > RETOUCH_MAX_BYTES) throw new Error('請選擇 20 MiB 以內的圖片');
  const wasmUrl = new URL(import.meta.env.BASE_URL + 'wasm/media_wasm.wasm', window.location.href);
  engine ??= MediaWasmEngine.load(wasmUrl.href).catch((error) => {
    engine = undefined;
    throw error;
  });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { format, width, height } = (await engine).inspectImage(bytes);
  if (!width || !height || (format !== 'jpeg' && format !== 'png' && format !== 'webp')) {
    throw new Error('請選擇有效的 JPEG、PNG 或 WebP');
  }
  if (width * height > 24_000_000 || Math.max(width, height) > 8192) {
    throw new Error('原圖最多 2,400 萬像素，任一邊不得超過 8,192 px');
  }
  return createImageBitmap(new Blob([bytes], { type: format === 'jpeg' ? 'image/jpeg' : 'image/' + format }), {
    imageOrientation: 'from-image',
  });
}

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
