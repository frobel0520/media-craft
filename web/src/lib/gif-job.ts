import type { GifWorkerRequest, GifWorkerResponse } from '../workers/gif.worker';

type Finished = Exclude<GifWorkerResponse, { type: 'progress' } | { type: 'error' }>;

export interface GifJob {
  result: Promise<Finished>;
  cancel(): void;
}

export function startGifJob(request: GifWorkerRequest, onProgress?: (count: number) => void): GifJob {
  const worker = new Worker(new URL('../workers/gif.worker.ts', import.meta.url), { type: 'module' });
  const result = new Promise<Finished>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<GifWorkerResponse>) => {
      const message = event.data;
      if (message.type === 'progress') {
        onProgress?.(message.count);
        return;
      }
      worker.terminate();
      if (message.type === 'error') reject(new Error(message.message));
      else resolve(message);
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error(request.type === 'build' ? '記憶體不足，請縮小尺寸或減少張數' : 'GIF 太大或格式特殊，瀏覽器無法完成壓縮'));
    };
  });
  worker.postMessage(request);
  return { result, cancel: () => worker.terminate() };
}
