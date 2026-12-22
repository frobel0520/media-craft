import type { GifWorkerRequest, GifWorkerResponse } from '../workers/gif.worker';

type Finished = Exclude<GifWorkerResponse, { type: 'attempt' } | { type: 'error' }>;

export interface GifJob {
  result: Promise<Finished>;
  cancel(): void;
}

export function startGifJob(request: GifWorkerRequest, onAttempt?: (count: number) => void): GifJob {
  const worker = new Worker(new URL('../workers/gif.worker.ts', import.meta.url), { type: 'module' });
  const result = new Promise<Finished>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<GifWorkerResponse>) => {
      const message = event.data;
      if (message.type === 'attempt') {
        onAttempt?.(message.count);
        return;
      }
      worker.terminate();
      if (message.type === 'error') reject(new Error(message.message));
      else resolve(message);
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error('GIF 太大或格式特殊，瀏覽器無法完成壓縮'));
    };
  });
  worker.postMessage(request);
  return { result, cancel: () => worker.terminate() };
}
