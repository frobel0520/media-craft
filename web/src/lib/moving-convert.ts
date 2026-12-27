import { buildColorTable, paint } from './color-table';
import type { Size } from './crop-box';
import { inspectMoving, movingFrames, type MovingFrame, type MovingInfo, type MovingKind, type ReadPicture } from './moving-image';
import { SMALL_QUALITY, WebpWriter, writeMoving, type WebpQuality } from './moving-write';
import type { MediaWasmEngine } from './wasm-client';
import type { WebpTiming } from './webp-anim';

export interface MovingSettings {
  target: MovingKind;
  /** 只用在 WebP。 */
  quality: WebpQuality;
  /** 播放幾次，0 是一直重複；null 和原檔一樣。 */
  plays: number | null;
  /** 只用在 GIF：半透明與透明的地方填上這個顏色；null 是保留透明。 */
  background: string | null;
}

/** 半透明與透明的地方填上底色。 */
function fill(pixels: Uint8ClampedArray, color: string): void {
  const under = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  for (let at = 0; at < pixels.length; at += 4) {
    const alpha = pixels[at + 3]! / 255;
    if (alpha === 1) continue;
    for (let channel = 0; channel < 3; channel++) pixels[at + channel] = pixels[at + channel]! * alpha + under[channel]! * (1 - alpha);
    pixels[at + 3] = 255;
  }
}

/** 把同樣大小的畫面存成 WebP，依序減少顏色直到不超過上限；只有一格時是一般的圖片。給不能自己存 WebP 的瀏覽器用，在 Worker 裡執行。 */
export async function encodeWebpFrames(
  engine: MediaWasmEngine, frames: ReadonlyArray<Uint8ClampedArray<ArrayBuffer>>, size: Size, { seconds, plays }: WebpTiming, maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const timeOf = (index: number) => Math.round((index * seconds * 1000) / frames.length);
  for (const colors of [null, 256, 128, 64, 32, 16]) {
    const table = colors === null ? null : buildColorTable(frames, colors);
    const writer = new WebpWriter(size, plays, engine, null);
    for (const [index, frame] of frames.entries()) {
      // 會動時，抖色的雜點每一格都不同，反而讓沒有動的地方也變了。
      const pixels = table ? paint(table, frames.length > 1 ? table.apply(frame) : table.dither(frame, size.width)) : frame;
      await writer.add({ pixels, ms: timeOf(index + 1) - timeOf(index) });
      if (writer.bytes > maxBytes) break;
    }
    if (writer.bytes > maxBytes) continue;
    const file = await writer.finish();
    if (file.length <= maxBytes) return file;
  }
  throw new Error('畫面太複雜，檔案超過上限');
}

/** 換成另一種會動的圖片。`onProgress` 收到 0 到 99。在 Worker 裡執行。 */
export async function convertMoving(
  engine: MediaWasmEngine, bytes: Uint8Array<ArrayBuffer>, { target, quality, plays, background }: MovingSettings, onProgress: (percent: number) => void, read?: ReadPicture,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; info: MovingInfo }> {
  const source = inspectMoving(engine, bytes);
  async function* frames(): AsyncGenerator<MovingFrame> {
    for await (const frame of movingFrames(engine, bytes, read)) {
      if (target === 'gif' && background !== null) fill(frame.pixels, background);
      yield frame;
    }
  }
  const times = target === 'gif' && source.frames === 1 ? 1 : plays ?? source.plays;
  const result = await writeMoving(engine, { target, quality: quality === 'small' ? SMALL_QUALITY : null, size: source, plays: times }, source.frames, frames, onProgress);
  return { bytes: result, info: inspectMoving(engine, result) };
}
