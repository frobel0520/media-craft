import type { Box, Size } from './crop-box';
import { countEdges, SPLIT_MAX_BYTES, SPLIT_MAX_PIXELS } from './image-split';
import { readPhoto } from './retouch-canvas';

export interface SplitSource extends Size {
  file: File;
  type: string;
  /** 見 `countEdges`。 */
  edges: number[];
}

/** 找邊緣用不到更寬的畫面，縮小可以快很多。 */
const SCAN_WIDTH = 720;
const SCAN_ROWS = 1024;

const LIMITS = { bytes: SPLIT_MAX_BYTES, pixels: SPLIT_MAX_PIXELS, side: 65_535 };

/** 讓畫面有機會更新。 */
const pause = () => new Promise((resolve) => setTimeout(resolve));

export async function openSplitSource(file: File): Promise<SplitSource> {
  const { bitmap, type } = await readPhoto(file, LIMITS);
  try {
    const { width, height } = bitmap;
    const canvas = new OffscreenCanvas(Math.min(width, SCAN_WIDTH), SCAN_ROWS);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('瀏覽器無法繪製圖片');
    const edges: number[] = [];
    for (let y = 0; y < height; y += SCAN_ROWS) {
      const rows = Math.min(SCAN_ROWS, height - y);
      context.clearRect(0, 0, canvas.width, SCAN_ROWS);
      context.drawImage(bitmap, 0, y, width, rows, 0, 0, canvas.width, rows);
      edges.push(...countEdges(context.getImageData(0, 0, canvas.width, rows).data, canvas.width));
      await pause();
    }
    return { file, type, width, height, edges };
  } finally {
    bitmap.close();
  }
}

/** 依序切出每一張，維持原本的格式。重新存成的圖片不含 EXIF 與 GPS。 */
export async function* splitImage({ file }: SplitSource, parts: readonly Box[]): AsyncGenerator<Blob, void> {
  const { bitmap, type } = await readPhoto(file, LIMITS);
  try {
    for (const { x, y, width, height } of parts) {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('瀏覽器無法繪製圖片');
      context.drawImage(bitmap, x, y, width, height, 0, 0, width, height);
      yield await canvas.convertToBlob({ type, quality: 0.92 });
    }
  } finally {
    bitmap.close();
  }
}
