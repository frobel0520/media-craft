/// <reference lib="webworker" />

import { errorMessage } from '../lib/error-message';
import { buildGif, type GifBuildOptions, type GifFrameSource } from '../lib/gif-build';
import { compressToTarget, type GifInfo, type GifSettings } from '../lib/gif-target';
import { MediaWasmEngine } from '../lib/wasm-client';

export type GifWorkerRequest = { wasmUrl: string } & (
  | { type: 'inspect'; buffer: ArrayBuffer }
  | { type: 'compress'; buffer: ArrayBuffer; settings: GifSettings }
  | { type: 'target'; buffer: ArrayBuffer; targetBytes: number; frameStep: number }
  | { type: 'build'; frames: GifFrameSource[]; options: GifBuildOptions }
);

export type GifWorkerResponse =
  | { type: 'inspected'; info: GifInfo }
  /** 壓縮時是第幾次嘗試，合成時是完成了幾張。 */
  | { type: 'progress'; count: number }
  | { type: 'built'; buffer: ArrayBuffer; info: GifInfo }
  | { type: 'compressed'; buffer: ArrayBuffer; info: GifInfo; settings: GifSettings; reached: boolean }
  | { type: 'error'; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: GifWorkerResponse, transfer: Transferable[] = []) => ctx.postMessage(message, transfer);

/** 每個 worker 只做一件工作，取消時直接終止，不影響其他工具。 */
ctx.onmessage = async (event: MessageEvent<GifWorkerRequest>) => {
  const request = event.data;
  try {
    const engine = await MediaWasmEngine.load(request.wasmUrl);
    if (request.type === 'build') {
      const { bytes, info } = await buildGif(engine, request.frames, request.options, (count) => post({ type: 'progress', count }));
      const buffer = bytes.buffer as ArrayBuffer;
      post({ type: 'built', buffer, info }, [buffer]);
      return;
    }
    const source = new Uint8Array(request.buffer);
    const sourceInfo = engine.inspectGif(source);
    if (request.type === 'inspect') {
      post({ type: 'inspected', info: sourceInfo });
      return;
    }
    let count = 0;
    const compress = (settings: GifSettings) => {
      post({ type: 'progress', count: ++count });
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
    post({ type: 'error', message: errorMessage(failure, '無法處理這個 GIF，請重試') });
  }
};
