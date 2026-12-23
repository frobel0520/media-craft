/// <reference lib="webworker" />

import { loadCollageImage, renderCollage, type CollageJob, type LoadedImage } from '../lib/collage-render';
import { errorMessage } from '../lib/error-message';

export type CollageWorkerRequest = { type: 'load'; files: File[] } | ({ type: 'render' } & CollageJob);

export type CollageWorkerResponse =
  | { type: 'loaded'; index: number; image: LoadedImage }
  | { type: 'unreadable'; index: number; message: string }
  | { type: 'progress'; count: number }
  | { type: 'done'; output?: { blob: Blob; width: number; height: number; reduced: boolean } }
  | { type: 'error'; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: CollageWorkerResponse, transfer: Transferable[] = []) => ctx.postMessage(message, transfer);

/** 每個 worker 只做一件工作，取消時直接終止。 */
ctx.onmessage = async (event: MessageEvent<CollageWorkerRequest>) => {
  const request = event.data;
  try {
    if (request.type === 'render') {
      post({ type: 'done', output: await renderCollage(request, (count) => post({ type: 'progress', count })) });
      return;
    }
    for (const [index, file] of request.files.entries()) {
      try {
        const image = await loadCollageImage(file);
        post({ type: 'loaded', index, image }, [image.preview]);
      } catch (failure) {
        post({ type: 'unreadable', index, message: errorMessage(failure, '無法讀取圖片') });
      }
    }
    post({ type: 'done' });
  } catch (failure) {
    post({ type: 'error', message: errorMessage(failure, '無法拼接圖片，請重試') });
  }
};
