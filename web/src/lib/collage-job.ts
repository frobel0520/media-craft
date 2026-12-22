import type { CollageWorkerRequest, CollageWorkerResponse } from '../workers/collage.worker';

type Finished = Extract<CollageWorkerResponse, { type: 'done' }>;
type Update = Exclude<CollageWorkerResponse, { type: 'done' } | { type: 'error' }>;

export interface CollageTask {
  result: Promise<Finished>;
  cancel(): void;
}

export function startCollageTask(request: CollageWorkerRequest, onUpdate: (update: Update) => void): CollageTask {
  const worker = new Worker(new URL('../workers/collage.worker.ts', import.meta.url), { type: 'module' });
  const result = new Promise<Finished>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<CollageWorkerResponse>) => {
      const message = event.data;
      if (message.type === 'done') {
        worker.terminate();
        resolve(message);
      } else if (message.type === 'error') {
        worker.terminate();
        reject(new Error(message.message));
      } else {
        onUpdate(message);
      }
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error('記憶體不足，請縮小尺寸或減少張數'));
    };
  });
  worker.postMessage(request);
  return { result, cancel: () => worker.terminate() };
}
