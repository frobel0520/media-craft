import type { GifWorkerRequest, GifWorkerResponse } from '../workers/gif.worker';

type Finished = Exclude<GifWorkerResponse, { type: 'progress' | 'error' | 'frame' | 'end' }>;
type GifFrame = Extract<GifWorkerResponse, { type: 'frame' }>;

const openWorker = () => new Worker(new URL('../workers/gif.worker.ts', import.meta.url), { type: 'module' });

export interface GifJob {
  result: Promise<Finished>;
  cancel(): void;
}

export function startGifJob(request: GifWorkerRequest, onProgress?: (count: number) => void): GifJob {
  const worker = openWorker();
  const result = new Promise<Finished>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<GifWorkerResponse>) => {
      const message = event.data;
      if (message.type === 'progress') {
        onProgress?.(message.count);
        return;
      }
      worker.terminate();
      if (message.type === 'error') reject(new Error(message.message));
      else resolve(message as Finished);
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error(request.type === 'build' ? '記憶體不足，請縮小尺寸或減少檔案' : 'GIF 太大或格式特殊，瀏覽器無法處理'));
    };
  });
  worker.postMessage(request);
  return { result, cancel: () => worker.terminate() };
}

/** 依序取出編輯後的每一格。用完一格才會要下一格。 */
export async function* startGifFrames(request: Extract<GifWorkerRequest, { type: 'frames' }>, signal: AbortSignal): AsyncGenerator<GifFrame, void> {
  const worker = openWorker();
  const receive = () => new Promise<GifFrame | null>((resolve, reject) => {
    signal.throwIfAborted();
    signal.onabort = () => reject(signal.reason);
    worker.onmessage = ({ data }: MessageEvent<GifWorkerResponse>) => {
      if (data.type === 'frame') resolve(data);
      else if (data.type === 'end') resolve(null);
      else if (data.type === 'error') reject(new Error(data.message));
    };
    worker.onerror = () => reject(new Error('GIF 太大或格式特殊，瀏覽器無法處理'));
  });
  try {
    worker.postMessage(request);
    for (let frame = await receive(); frame; frame = await receive()) {
      yield frame;
      worker.postMessage(null);
    }
  } finally {
    signal.onabort = null;
    worker.terminate();
  }
}
