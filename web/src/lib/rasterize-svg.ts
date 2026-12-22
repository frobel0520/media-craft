import { UnreadableImageError } from './decode-image';

const MAX_SIDE = 8192;
/** SVG 規格的預設尺寸：沒有寬高也沒有 viewBox 時使用。 */
const FALLBACK = { width: 300, height: 150 };

export function isSvgFile(file: Pick<File, 'name' | 'type'>): boolean {
  return file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
}

function readLength(value: string | null): number | null {
  const match = /^\s*(\d*\.?\d+)(px)?\s*$/.exec(value ?? '');
  const length = match ? Number(match[1]) : 0;
  return length > 0 ? length : null;
}

/** 依原始寬高決定放大幾倍。 */
type ScaleFor = (natural: { width: number; height: number }) => number;

/** 把根元素寫上明確的像素寬高：有些瀏覽器遇到只有 viewBox 的 SVG 會畫不出來，放大時也才會清晰。 */
export function sizeSvg(source: string, scaleFor: ScaleFor = () => 1): { svg: string; width: number; height: number } {
  const parsed = new DOMParser().parseFromString(source, 'image/svg+xml');
  const root = parsed.documentElement;
  if (root.localName !== 'svg' || parsed.querySelector('parsererror')) {
    throw new UnreadableImageError('這個 SVG 的內容不完整或格式錯誤，無法讀取');
  }
  const box = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const view = box.length === 4 && box[2] > 0 && box[3] > 0 ? { width: box[2], height: box[3] } : null;
  let width = readLength(root.getAttribute('width'));
  let height = readLength(root.getAttribute('height'));
  if (view) {
    if (width && !height) height = (width * view.height) / view.width;
    if (height && !width) width = (height * view.width) / view.height;
  }
  const natural = width && height ? { width, height } : (view ?? FALLBACK);
  if (!view) root.setAttribute('viewBox', `0 0 ${natural.width} ${natural.height}`);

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
 * 背景執行緒的 createImageBitmap 讀不了 SVG，所以先在頁面上畫成 PNG 再交給它。
 * 以 <img> 載入的 SVG 不會執行腳本，也不會讀取外部檔案。
 */
export async function rasterizeSvg(file: Blob, scaleFor?: ScaleFor): Promise<ArrayBuffer> {
  const { svg, width, height } = sizeSvg(await file.text(), scaleFor);
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d')!.drawImage(image, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('canvas.toBlob returned null');
    return await blob.arrayBuffer();
  } catch {
    throw new UnreadableImageError('瀏覽器無法畫出這個 SVG，檔案可能太大或內容有誤');
  } finally {
    URL.revokeObjectURL(url);
  }
}
