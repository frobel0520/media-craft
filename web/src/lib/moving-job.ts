import type { MovingRequest, MovingResponse } from '../workers/moving.worker';
import type { MovingSettings } from './moving-convert';
import type { MovingInfo } from './moving-image';
import { currentWasmUrl } from './wasm-url';
import type { WebpTiming } from './webp-anim';

interface MovingJob<T> {
  result: Promise<T>;
  cancel: () => void;
}

function start<T>(request: MovingRequest, transfer: ArrayBuffer[], onProgress?: (percent: number) => void): MovingJob<T> {
  const worker = new Worker(new URL('../workers/moving.worker.ts', import.meta.url), { type: 'module' });
  const result = new Promise<T>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<MovingResponse>) => {
      if ('percent' in data) return onProgress?.(data.percent);
      worker.terminate();
      if ('error' in data) reject(new Error(data.error));
      else resolve(data as T);
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error('這張動圖太大，瀏覽器放不下'));
    };
  });
  worker.postMessage(request, transfer);
  return { result, cancel: () => worker.terminate() };
}

/** 在背景讀取或轉換一張動圖，畫面不會卡住。沒有 `settings` 時只讀取尺寸與格數。 */
export const startMovingJob = (wasmUrl: string, buffer: ArrayBuffer, settings?: MovingSettings, onProgress?: (percent: number) => void) =>
  start<{ info: MovingInfo; buffer?: ArrayBuffer }>({ wasmUrl, buffer, settings }, [buffer], onProgress);

/** 在背景把畫好的每一格存成不超過 `maxBytes` 的 WebP；瀏覽器不能自己存 WebP 時用。 */
export async function webpWithoutBrowser(frames: readonly ImageData[], timing: WebpTiming, maxBytes: number, signal?: AbortSignal): Promise<ArrayBuffer> {
  signal?.throwIfAborted();
  const { width, height } = frames[0]!;
  const { result, cancel } = start<{ buffer: ArrayBuffer }>(
    { wasmUrl: currentWasmUrl(), frames: frames.map(({ data }) => data.buffer), size: { width, height }, timing, maxBytes }, frames.map(({ data }) => data.buffer),
  );
  const stopped = new Promise<never>((_, reject) => {
    signal?.addEventListener('abort', () => {
      cancel();
      reject(signal.reason as Error);
    }, { once: true });
  });
  return (await Promise.race([result, stopped])).buffer;
}
