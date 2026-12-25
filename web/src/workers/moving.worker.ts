/// <reference lib="webworker" />

import { errorMessage } from '../lib/error-message';
import { convertMoving, type MovingSettings } from '../lib/moving-convert';
import { inspectMoving, type MovingInfo } from '../lib/moving-image';
import { MediaWasmEngine } from '../lib/wasm-client';

/** 沒有 `settings` 時只讀取尺寸與格數。 */
export interface MovingRequest {
  wasmUrl: string;
  buffer: ArrayBuffer;
  settings?: MovingSettings;
}
export type MovingResponse = { percent: number } | { info: MovingInfo; buffer?: ArrayBuffer } | { error: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

/** 每個 worker 只做一件工作，取消時直接終止。 */
ctx.onmessage = async ({ data: { wasmUrl, buffer, settings } }: MessageEvent<MovingRequest>) => {
  const post = (message: MovingResponse, transfer: Transferable[] = []) => ctx.postMessage(message, transfer);
  try {
    const engine = await MediaWasmEngine.load(wasmUrl);
    const source = new Uint8Array(buffer);
    if (!settings) return post({ info: inspectMoving(engine, source) });
    const { bytes, info } = await convertMoving(engine, source, settings, (percent) => post({ percent }));
    post({ info, buffer: bytes.buffer }, [bytes.buffer]);
  } catch (failure) {
    post({ error: errorMessage(failure, '無法處理這張動圖，請重試') });
  }
};
