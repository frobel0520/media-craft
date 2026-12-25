import type { MovingRequest, MovingResponse } from '../workers/moving.worker';
import type { MovingSettings } from './moving-convert';
import type { MovingInfo } from './moving-image';

interface MovingJob {
  result: Promise<{ info: MovingInfo; buffer?: ArrayBuffer }>;
  cancel: () => void;
}

/** 在背景讀取或轉換一張動圖，畫面不會卡住。沒有 `settings` 時只讀取尺寸與格數。 */
export function startMovingJob(wasmUrl: string, buffer: ArrayBuffer, settings?: MovingSettings, onProgress?: (percent: number) => void): MovingJob {
  const worker = new Worker(new URL('../workers/moving.worker.ts', import.meta.url), { type: 'module' });
  const result = new Promise<{ info: MovingInfo; buffer?: ArrayBuffer }>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<MovingResponse>) => {
      if ('percent' in data) return onProgress?.(data.percent);
      worker.terminate();
      if ('error' in data) reject(new Error(data.error));
      else resolve(data);
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error('這張動圖太大，瀏覽器放不下'));
    };
  });
  const request: MovingRequest = { wasmUrl, buffer, settings };
  worker.postMessage(request, [buffer]);
  return { result, cancel: () => worker.terminate() };
}
