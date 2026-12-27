import type { GifWorkerFrame, GifWorkerRequest, GifWorkerResponse } from '../workers/gif.worker';

type Finished = Exclude<GifWorkerResponse, { type: 'progress' | 'error' | 'frame' | 'end' }>;
type GifFrame = Extract<GifWorkerResponse, { type: 'frame' }>;

const TOO_LARGE = '動圖太大或格式特殊，瀏覽器無法處理';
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
      reject(new Error(request.type === 'build' ? '記憶體不足，請縮小尺寸或減少檔案' : TOO_LARGE));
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
    worker.onerror = () => reject(new Error(TOO_LARGE));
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

export interface MovingSaver {
  /** 存好這一格才會完成，畫面不會堆在記憶體裡。`pixels` 交出去之後不能再用。 */
  add(pixels: ArrayBuffer, ms: number): Promise<void>;
  finish(): Promise<Extract<GifWorkerResponse, { type: 'edited' }>>;
  /** 完成後也要呼叫。還沒完成時，等待中的那一格會丟出錯誤。 */
  close(): void;
}

/** 在背景把一格一格的畫面存成 GIF 或 WebP。 */
export async function openMovingSaver(request: Extract<GifWorkerRequest, { type: 'write' }>): Promise<MovingSaver> {
  const worker = openWorker();
  let stop = () => {};
  const send = (message: GifWorkerRequest | GifWorkerFrame, transfer: Transferable[] = []) => new Promise<GifWorkerResponse>((resolve, reject) => {
    stop = () => reject(new DOMException('已取消', 'AbortError'));
    worker.onmessage = ({ data }: MessageEvent<GifWorkerResponse>) => (data.type === 'error' ? reject(new Error(data.message)) : resolve(data));
    worker.onerror = () => reject(new Error(TOO_LARGE));
    worker.postMessage(message, transfer);
  });
  await send(request);
  return {
    add: async (pixels, ms) => void await send({ pixels, ms }, [pixels]),
    finish: async () => await send(null) as Extract<GifWorkerResponse, { type: 'edited' }>,
    close: () => {
      worker.terminate();
      stop();
    },
  };
}
