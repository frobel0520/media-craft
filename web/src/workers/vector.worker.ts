/// <reference lib="webworker" />

import type { Size } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';
import { readPixels } from '../lib/photo-pixels';
import type { Pixels } from '../lib/scan-detect';
import { guessKind, vectorize, type Vector, type VectorKind, type VectorOptions } from '../lib/vectorize';

/** `open` 讀進圖片；之後每次改設定只要送 `trace`。 */
export type VectorRequest = { open: File; wasmUrl: string } | { trace: VectorOptions };
export type VectorResponse = { opened: Size & { kind: VectorKind } } | { vector: Vector } | { error: string };

/** 描圖用的最長邊。更大不會更準，只會更慢。 */
const WORK_SIDE = 1400;

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: VectorResponse) => ctx.postMessage(message);
let image: { photo: Pixels; original: Size } | null = null;

ctx.onmessage = async ({ data: request }: MessageEvent<VectorRequest>) => {
  try {
    if ('open' in request) {
      image = await readPixels(request.open, request.wasmUrl, WORK_SIDE, false);
      post({ opened: { ...image.original, kind: guessKind(image.photo.data) } });
    } else {
      post({ vector: vectorize(image!.photo, image!.original, request.trace) });
    }
  } catch (failure) {
    post({ error: errorMessage(failure, 'open' in request ? '無法讀取這張圖片' : '無法轉成 SVG，請把「細節」調低再試') });
  }
};
