/// <reference lib="webworker" />

import type { Size } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';
import { convertMoving, encodeWebpFrames, type MovingSettings } from '../lib/moving-convert';
import { inspectMoving, type MovingInfo } from '../lib/moving-image';
import { MediaWasmEngine } from '../lib/wasm-client';
import type { WebpTiming } from '../lib/webp-anim';

/** 沒有 `settings` 時只讀取尺寸與格數。 */
export interface ConvertRequest {
  wasmUrl: string;
  buffer: ArrayBuffer;
  settings?: MovingSettings;
}
/** 把畫好的每一格存成 WebP。 */
export interface FramesRequest {
  wasmUrl: string;
  frames: ArrayBuffer[];
  size: Size;
  timing: WebpTiming;
  maxBytes: number;
}
export type MovingRequest = ConvertRequest | FramesRequest;
export type MovingResponse = { percent: number } | { info?: MovingInfo; buffer?: ArrayBuffer } | { error: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

/** 每個 worker 只做一件工作，取消時直接終止。 */
ctx.onmessage = async ({ data }: MessageEvent<MovingRequest>) => {
  const post = (message: MovingResponse, transfer: Transferable[] = []) => ctx.postMessage(message, transfer);
  try {
    const engine = await MediaWasmEngine.load(data.wasmUrl);
    if ('frames' in data) {
      const { buffer } = await encodeWebpFrames(engine, data.frames.map((frame) => new Uint8ClampedArray(frame)), data.size, data.timing, data.maxBytes);
      return post({ buffer }, [buffer]);
    }
    const source = new Uint8Array(data.buffer);
    if (!data.settings) return post({ info: inspectMoving(engine, source) });
    const { bytes, info } = await convertMoving(engine, source, data.settings, (percent) => post({ percent }));
    post({ info, buffer: bytes.buffer }, [bytes.buffer]);
  } catch (failure) {
    post({ error: errorMessage(failure, '無法處理這張動圖，請重試') });
  }
};
