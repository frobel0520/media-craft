import { UnreadableImageError } from './decode-image';
import { readViewBox, toPixels } from './svg-units';

const MAX_SIDE = 8192;
/** SVG 規格的預設尺寸：沒有寬高也沒有 viewBox 時使用。 */
const FALLBACK = { width: 300, height: 150 };

export function isSvgFile(file: Pick<File, 'name' | 'type'>): boolean {
  return file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
}

/** 公釐、英吋這些單位換算成像素；百分比要看放在哪裡，當作沒寫。 */
function readLength(value: string | null): number | null {
  const length = /%\s*$/.test(value ?? '') ? 0 : toPixels(value, 0);
  return length > 0 ? length : null;
}

/** 讀出 SVG 與它原本的大小；沒有 `viewBox` 的補上。 */
export function parseSvg(source: string): { parsed: Document; width: number; height: number } {
  const parsed = new DOMParser().parseFromString(source, 'image/svg+xml');
  const root = parsed.documentElement;
  if (root.localName !== 'svg' || parsed.querySelector('parsererror')) {
    throw new UnreadableImageError('這個 SVG 的內容不完整或格式錯誤，無法讀取');
  }
  const view = readViewBox(root.getAttribute('viewBox'));
  let width = readLength(root.getAttribute('width'));
  let height = readLength(root.getAttribute('height'));
  if (view) {
    if (width && !height) height = (width * view.height) / view.width;
    if (height && !width) width = (height * view.width) / view.height;
  }
  const natural = width && height ? { width, height } : view ? { width: view.width, height: view.height } : FALLBACK;
  if (!view) root.setAttribute('viewBox', `0 0 ${natural.width} ${natural.height}`);
  return { parsed, ...natural };
}

/** 依原始寬高決定放大幾倍。 */
type ScaleFor = (natural: { width: number; height: number }) => number;

/** 把根元素寫上明確的像素寬高：有些瀏覽器遇到只有 viewBox 的 SVG 會畫不出來，放大時也才會清晰。 */
export function sizeSvg(source: string, scaleFor: ScaleFor = () => 1): { svg: string; width: number; height: number } {
  const { parsed, ...natural } = parseSvg(source);
  const root = parsed.documentElement;
  const scale = Math.min(Math.max(1, scaleFor(natural)), MAX_SIDE / Math.max(natural.width, natural.height));
  const size = {
    width: Math.max(1, Math.round(natural.width * scale)),
    height: Math.max(1, Math.round(natural.height * scale)),
  };
  root.setAttribute('width', String(size.width));
  root.setAttribute('height', String(size.height));
  return { svg: new XMLSerializer().serializeToString(parsed), ...size };
}

/**
 * 把 SVG 載入成圖片再交給 `draw`。以 <img> 載入的 SVG 不會執行腳本，也不會讀取外部檔案。
 * 裡面有網頁內容（流程圖常見）時，用 blob: 畫過的畫布讀不出像素，data: 才可以。
 */
export async function withSvgImage<T>(source: string, draw: (image: HTMLImageElement) => T | Promise<T>): Promise<T> {
  const inline = source.includes('foreignObject');
  const url = inline ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}` : URL.createObjectURL(new Blob([source], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return await draw(image);
  } finally {
    if (!inline) URL.revokeObjectURL(url);
  }
}

/**
 * 背景執行緒的 createImageBitmap 讀不了 SVG，所以先在頁面上畫成 PNG 再交給它。
 */
export async function rasterizeSvg(file: Blob, scaleFor?: ScaleFor): Promise<ArrayBuffer> {
  const { svg, width, height } = sizeSvg(await file.text(), scaleFor);
  try {
    return await withSvgImage(svg, async (image) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d')!.drawImage(image, 0, 0, width, height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('canvas.toBlob returned null');
      return blob.arrayBuffer();
    });
  } catch {
    throw new UnreadableImageError('瀏覽器無法畫出這個 SVG，檔案可能太大或內容有誤');
  }
}
