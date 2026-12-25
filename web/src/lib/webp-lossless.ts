import { buildColorTable, paint } from './color-table';
import type { Size } from './crop-box';
import type { MediaWasmEngine } from './wasm-client';
import { pictureOf, webpChunk, webpFile } from './webp-anim';

/** 照片自己壓只比瀏覽器小一到三成，一百萬像素卻要兩秒左右；比 1920×1080 大的照片先交給瀏覽器。 */
const OWN_PIXELS = 1 << 21;
/** 夠放 4K 畫面；再大就會占用太多記憶體。 */
const MOST_PIXELS = 1 << 23;
/** 壓到指定大小要試好幾次，照片先縮到這個大小，免得等太久。 */
const TARGET_PIXELS = 1 << 22;
/** 超過這個大小就另開一份記憶體，用完就丟。 */
const SMALL_PIXELS = 1 << 20;

export const ownLosslessWebp = (engine: MediaWasmEngine, pixels: Uint8ClampedArray, { width }: Size): Uint8Array<ArrayBuffer> => (
  webpFile([webpChunk('VP8L', engine.encodeWebp(pixels, width))]));

/** Chrome 與 Firefox 把品質設成 1 就是無損；存出來不是無損（或根本不是 WebP）時回傳 null。 */
async function browserLosslessWebp(canvas: OffscreenCanvas): Promise<Uint8Array<ArrayBuffer> | null> {
  const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 1 });
  if (blob.type !== 'image/webp') return null;
  const picture = pictureOf(new Uint8Array(await blob.arrayBuffer()));
  return String.fromCharCode(...picture.subarray(0, 4)) === 'VP8L' ? webpFile([picture]) : null;
}

/** 大多數像素和左邊或上面的一樣，例如截圖。瀏覽器壓這種圖，檔案會大好幾十倍。 */
export function mostlyRepeats(pixels: Uint8ClampedArray, width: number): boolean {
  const words = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.length / 4);
  let same = 0;
  for (let at = width; at < words.length; at++) if (words[at] === words[at - 1] || words[at] === words[at - width]) same++;
  return same * 2 > words.length;
}

/** 壓到指定大小時，一開始的比例。截圖不縮小也可能就夠小，先試原本的尺寸。 */
export function startScale({ width, height }: Size, pixels: () => Uint8ClampedArray): number {
  const area = width * height;
  if (area <= TARGET_PIXELS || (area <= MOST_PIXELS && mostlyRepeats(pixels(), width))) return 1;
  return Math.sqrt(TARGET_PIXELS / area);
}

/** 每個像素都不變的 WebP；完全透明的像素不保留顏色。 */
export async function encodeLosslessWebp(engine: MediaWasmEngine, canvas: OffscreenCanvas): Promise<Uint8Array<ArrayBuffer>> {
  const { width, height } = canvas;
  const area = width * height;
  const pixels = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
  if (area > MOST_PIXELS || (area > OWN_PIXELS && !mostlyRepeats(pixels, width))) {
    const byBrowser = await browserLosslessWebp(canvas);
    if (byBrowser) return byBrowser;
    if (area > MOST_PIXELS) throw new Error('圖片太大，這個瀏覽器無法存成無損的 WebP。請縮小尺寸，或改選 PNG 或 JPEG');
  }
  return ownLosslessWebp(area > SMALL_PIXELS ? await engine.fresh() : engine, pixels, canvas);
}

/** 瀏覽器不能調 WebP 的品質時，減少到最多 `colors` 種顏色來縮小檔案。 */
export async function encodeFewColorsWebp(engine: MediaWasmEngine, pixels: Uint8ClampedArray, size: Size, colors: number): Promise<Uint8Array<ArrayBuffer>> {
  const table = buildColorTable([pixels], colors);
  return ownLosslessWebp(size.width * size.height > SMALL_PIXELS ? await engine.fresh() : engine, paint(table, table.dither(pixels, size.width)), size);
}
