/// <reference lib="webworker" />

import { compressToTarget, type GifInfo, type GifSettings } from '../lib/gif-target';
import { MediaWasmEngine } from '../lib/wasm-client';

export type GifWorkerRequest = { wasmUrl: string; buffer: ArrayBuffer } & (
  | { type: 'inspect' }
  | { type: 'compress'; settings: GifSettings }
  | { type: 'target'; targetBytes: number; frameStep: number }
);

export type GifWorkerResponse =
  | { type: 'inspected'; info: GifInfo }
  | { type: 'attempt'; count: number }
  | { type: 'compressed'; buffer: ArrayBuffer; info: GifInfo; settings: GifSettings; reached: boolean }
  | { type: 'error'; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: GifWorkerResponse, transfer: Transferable[] = []) => ctx.postMessage(message, transfer);

/** 每個 worker 只做一件工作，取消時直接終止，不影響其他工具。 */
ctx.onmessage = async (event: MessageEvent<GifWorkerRequest>) => {
  const request = event.data;
  try {
    const engine = await MediaWasmEngine.load(request.wasmUrl);
    const source = new Uint8Array(request.buffer);
    const sourceInfo = engine.inspectGif(source);
    if (request.type === 'inspect') {
      post({ type: 'inspected', info: sourceInfo });
      return;
    }
    let count = 0;
    const compress = (settings: GifSettings) => {
      post({ type: 'attempt', count: ++count });
      return engine.compressGif(source, settings);
    };
    const result =
      request.type === 'target'
        ? compressToTarget(request.targetBytes, sourceInfo.width, request.frameStep, compress)
        : { output: compress(request.settings), settings: request.settings, reached: true };
    const info = engine.inspectGif(result.output);
    const buffer = result.output.slice().buffer;
    post({ type: 'compressed', buffer, info, settings: result.settings, reached: result.reached }, [buffer]);
  } catch (failure) {
    post({ type: 'error', message: failure instanceof Error ? failure.message : '壓縮 GIF 時發生未知錯誤' });
  }
};
