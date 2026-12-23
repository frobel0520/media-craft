import type { MediaWasmEngine } from './wasm-client';
import type { FaviconBundle } from '../types';
import { decodeImage } from './decode-image';
import { buildManifest, iconSpecs, type FaviconOptions } from './favicon-kit';

const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 36_000_000;

export async function renderFaviconBundle(
  engine: MediaWasmEngine,
  buffer: ArrayBuffer,
  options: FaviconOptions,
): Promise<FaviconBundle> {
  if (!buffer.byteLength || buffer.byteLength > MAX_FILE_BYTES) {
    throw new Error('請選擇 32 MB 以內的圖片');
  }
  const info = engine.inspectImage(new Uint8Array(buffer));
  if (info.format === 'unknown' || info.format === 'svg') {
    throw new Error('無法讀取這張圖片，請改用 PNG、JPEG、WebP 或 SVG');
  }
  if (info.width && info.height && info.width * info.height > MAX_IMAGE_PIXELS) {
    throw new Error('圖片太大，最多 3,600 萬像素');
  }

  const bitmap = await decodeImage(new Blob([buffer], { type: info.mimeType }));
  try {
    if (bitmap.width * bitmap.height > MAX_IMAGE_PIXELS) {
      throw new Error('圖片太大，最多 3,600 萬像素');
    }
    const files: FaviconBundle['files'] = [];
    for (const icon of iconSpecs(options)) {
      const canvas = new OffscreenCanvas(icon.size, icon.size);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('瀏覽器無法產生圖示，請更新瀏覽器');
      if (icon.filledContent !== null) {
        context.fillStyle = options.background;
        context.fillRect(0, 0, icon.size, icon.size);
      }
      const scale = (icon.size * (icon.filledContent ?? 1)) / Math.max(bitmap.width, bitmap.height);
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, Math.floor((icon.size - width) / 2), Math.floor((icon.size - height) / 2), width, height);
      const png = await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
      const output = icon.type === 'image/x-icon'
        ? engine.encodeIco(new Uint8Array(png), icon.size, icon.size).slice().buffer
        : png;
      files.push({ name: icon.name, size: icon.size, type: icon.type, buffer: output });
    }
    const manifest = buildManifest(options);
    const zip = engine.buildZip([
      ...files.map(({ name, buffer }) => ({ name, bytes: new Uint8Array(buffer) })),
      { name: 'site.webmanifest', bytes: new TextEncoder().encode(manifest) },
    ]);
    return { files, manifest, zip: zip.slice().buffer };
  } finally {
    bitmap.close();
  }
}
