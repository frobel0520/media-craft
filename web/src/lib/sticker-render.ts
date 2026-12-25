import { subjectBounds } from './backdrop';
import type { Size } from './crop-box';
import type { CutoutEngine } from './cutout-engine';
import { decodeRetouchImage } from './retouch-canvas';
import {
  chooseMethod, hasTransparency, plainColor, removePlain, STICKER, STICKER_MARGIN, type Method,
} from './sticker';
import type { StickerImage, StickerPlatform } from './sticker-platforms';
import { placeMoving, STILL, type Movement } from './sticker-motion';

/** 貼圖最大只有 370 × 320，先縮到這個大小再去背，40 張也不會等太久。 */
const WORK_SIDE = 1024;
/** 比這個還淡的是去背留下的殘影。 */
const HAZE = 16;

/** 貼圖很小又要讀回像素，用軟體繪圖比在顯示卡之間搬動快。 */
const SOFTWARE = { willReadFrequently: true };

export interface StickerArt {
  /** 去好背並裁掉四周空白的圖案。 */
  canvas: HTMLCanvasElement;
  method: Method;
  /** 整張都不透明，上傳可能被退件。 */
  opaque: boolean;
}

export interface StickerStyle {
  /** 外框的粗細，0 是不加。 */
  outline: number;
  textColor: string;
}

export function surface({ width, height }: Size, options?: CanvasRenderingContext2DSettings): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const ctx = canvas.getContext('2d', options);
  if (!ctx) throw new Error('瀏覽器無法處理圖片，請重新整理頁面後再試');
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

/** 一張圖或一段動畫的每一格，去好背並一起裁掉四周空白，格與格之間的位置不變。 */
export interface FrameArt {
  frames: HTMLCanvasElement[];
  method: Method;
  opaque: boolean;
}

/** 縮到 `side` 以內再處理。 */
export function toSurface(image: CanvasImageSource & Size, side: number): CanvasRenderingContext2D {
  const scale = Math.min(1, side / Math.max(image.width, image.height));
  const source = surface({ width: image.width * scale, height: image.height * scale }, SOFTWARE);
  source.drawImage(image, 0, 0, source.canvas.width, source.canvas.height);
  return source;
}

/** 依序去背。整段用同一種方式與同一個底色，由第一格決定。 */
export async function clearBackgrounds(
  sources: CanvasRenderingContext2D[], wanted: Method | 'auto', engine: CutoutEngine, onFrame?: (done: number) => void,
): Promise<FrameArt> {
  let method: Method = 'keep';
  let color: ReturnType<typeof plainColor> = null;
  let [left, top, right, bottom] = [Infinity, Infinity, 0, 0];
  let opaque = false;
  for (const [index, source] of sources.entries()) {
    const { width, height } = source.canvas;
    const pixels = source.getImageData(0, 0, width, height);
    const { data } = pixels;
    if (!index) {
      method = wanted === 'auto' ? chooseMethod(pixels) : wanted;
      color = plainColor(pixels);
    }
    if (method === 'plain') removePlain(pixels, color);
    if (method === 'photo') {
      const { alpha, colors } = await engine.cut(source);
      data.set(colors);
      for (let pixel = 0; pixel < alpha.length; pixel++) data[pixel * 4 + 3] *= alpha[pixel] / 255;
    }
    for (let at = 3; at < data.length; at += 4) if (data[at] < HAZE) data[at] = 0;
    opaque ||= !hasTransparency(pixels);
    const bounds = subjectBounds(pixels);
    if (bounds) {
      [left, top] = [Math.min(left, bounds.x), Math.min(top, bounds.y)];
      [right, bottom] = [Math.max(right, bounds.x + bounds.width), Math.max(bottom, bounds.y + bounds.height)];
    }
    source.putImageData(pixels, 0, 0);
    onFrame?.(index + 1);
  }
  if (!right) throw new Error('去背後沒有留下任何東西');
  const frames = sources.map((source) => {
    const art = surface({ width: right - left, height: bottom - top }, SOFTWARE);
    art.drawImage(source.canvas, -left, -top);
    return art.canvas;
  });
  return { frames, method, opaque };
}

/** 讀取一張圖片，去背後裁掉四周的空白。 */
export async function prepareArt(file: File, wanted: Method | 'auto', engine: CutoutEngine): Promise<StickerArt> {
  const bitmap = await decodeRetouchImage(file);
  const source = toSurface(bitmap, WORK_SIDE);
  bitmap.close();
  const { frames: [canvas], ...rest } = await clearBackgrounds([source], wanted, engine);
  return { canvas: canvas!, ...rest };
}

const FONT = (size: number) => `800 ${size}px system-ui, -apple-system, "Segoe UI", "Noto Sans TC", sans-serif`;
/** 文字最高占貼圖的多少。 */
const TEXT_SHARE = 0.22;
const GAP = 4;

/** 文字越長字越小，一定放得進去。回傳字級與實際占的高度。 */
function fitText(ctx: CanvasRenderingContext2D, text: string, width: number, height: number) {
  ctx.font = FONT(100);
  const { width: natural, actualBoundingBoxAscent: up, actualBoundingBoxDescent: down } = ctx.measureText(text);
  const size = Math.min((height / (up + down)) * 100, (width / natural) * 100);
  return { size, up: (up * size) / 100, height: ((up + down) * size) / 100 };
}

/** 把圖案往外擴 `radius`，填成白色墊在下面。深色的聊天室背景上才看得清楚。 */
function outlined(layer: CanvasRenderingContext2D, radius: number): HTMLCanvasElement {
  const { width, height } = layer.canvas;
  let shape = surface({ width, height }, SOFTWARE);
  const pixels = layer.getImageData(0, 0, width, height);
  // 半透明的地方疊很多次會變實，所以只留清楚的部分當外框的形狀。
  for (let at = 0; at < pixels.data.length; at += 4) {
    pixels.data.fill(255, at, at + 3);
    pixels.data[at + 3] = (pixels.data[at + 3] - 96) * 4;
  }
  shape.putImageData(pixels, 0, 0);
  // 分幾次往外擴，每次只要往四周疊 12 個，比一次疊滿整圈快很多。
  const passes = Math.ceil(radius / 4);
  for (let pass = 0; pass < passes; pass++) {
    const wider = surface({ width, height }, SOFTWARE);
    wider.drawImage(shape.canvas, 0, 0);
    for (let step = 0; step < 12; step++) {
      const angle = ((step + (pass % 2) / 2) / 12) * 2 * Math.PI;
      wider.drawImage(shape.canvas, (Math.cos(angle) * radius) / passes, (Math.sin(angle) * radius) / passes);
    }
    shape = wider;
  }
  shape.drawImage(layer.canvas, 0, 0);
  return shape.canvas;
}

/** 畫出一張透明背景的貼圖。會動的貼圖一次畫一格，`index` 是動作的第幾格。 */
export function drawSticker(
  art: HTMLCanvasElement, text: string, { outline, textColor }: StickerStyle, size: Size = STICKER, margin = STICKER_MARGIN, movement: Movement = STILL, index = 0,
) {
  const layer = surface(size, SOFTWARE);
  const { width, height } = layer.canvas;
  const inset = margin + outline;
  let below = 0;
  if (text) {
    const line = fitText(layer, text, width - 2 * inset, (height - 2 * inset) * TEXT_SHARE);
    layer.font = FONT(line.size);
    layer.fillStyle = textColor;
    layer.textAlign = 'center';
    layer.fillText(text, width / 2, height - inset - line.height + line.up);
    below = line.height + GAP + outline;
  }
  const box = placeMoving(art, { x: inset, y: inset, width: width - 2 * inset, height: height - 2 * inset - below }, movement);
  const { pivot: [pivotX, pivotY], poses } = movement;
  const { x, y, turn, wide, tall } = poses[index]!;
  layer.translate(box.x + (pivotX + x) * box.width, box.y + (pivotY + y) * box.height);
  layer.rotate((turn * Math.PI) / 180);
  layer.scale(wide, tall);
  layer.drawImage(art, -pivotX * box.width, -pivotY * box.height, box.width, box.height);
  layer.resetTransform();
  return outline > 0 ? outlined(layer, outline) : layer.canvas;
}

/** 照平台的尺寸畫一張。外框的粗細以 LINE 貼圖為準，依比例放大縮小。 */
export const drawImage = (art: HTMLCanvasElement, text: string, style: StickerStyle, { size, margin }: Pick<StickerImage, 'size' | 'margin'>) =>
  drawSticker(art, text, { ...style, outline: Math.round((style.outline * size.width) / STICKER.width) }, size, margin);

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

export async function png(canvas: HTMLCanvasElement): Promise<ArrayBuffer> {
  const blob = await toBlob(canvas, 'image/png');
  if (!blob) throw new Error('無法輸出 PNG，請重試');
  return blob.arrayBuffer();
}

const WEBP_QUALITIES = [0.95, 0.85, 0.7, 0.5, 0.3];

/** 存成平台要的格式，太大時降低品質或減少顏色。 */
async function encode(canvas: HTMLCanvasElement, { type, maxBytes }: StickerImage): Promise<ArrayBuffer> {
  if (type === 'image/webp') {
    for (const quality of WEBP_QUALITIES) {
      const blob = await toBlob(canvas, type, quality);
      if (blob?.type !== type) {
        const { webpWithoutBrowser } = await import('./moving-job');
        const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
        return webpWithoutBrowser([pixels], { seconds: 0, plays: 0 }, maxBytes);
      }
      if (blob.size <= maxBytes) return blob.arrayBuffer();
    }
  } else {
    const file = await png(canvas);
    if (file.byteLength <= maxBytes) return file;
    const { encodePalettePng } = await import('./png');
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    for (const colors of [256, 128, 64]) {
      const { buffer } = await encodePalettePng(pixels, canvas, colors);
      if (buffer.byteLength <= maxBytes) return buffer;
    }
  }
  throw new Error('圖案太複雜，檔案超過上限');
}

/** 一組貼圖的所有檔案，檔名照平台的規定。 */
export async function stickerFiles(
  stickers: ReadonlyArray<{ art: HTMLCanvasElement; text: string }>, cover: number, style: StickerStyle, { image, extras, fileName }: StickerPlatform,
): Promise<Array<{ name: string; buffer: ArrayBuffer }>> {
  const files = [];
  for (const extra of extras) files.push({ name: extra.name, buffer: await encode(drawImage(stickers[cover]!.art, '', style, extra), extra) });
  for (const [index, { art, text }] of stickers.entries()) {
    const name = fileName(index);
    try {
      files.push({ name, buffer: await encode(drawImage(art, text, style, image), image) });
    } catch (failure) {
      throw failure instanceof Error ? new Error(`${name}：${failure.message}`, { cause: failure }) : failure;
    }
  }
  return files;
}
