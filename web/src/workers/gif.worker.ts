/// <reference lib="webworker" />

import { errorMessage } from '../lib/error-message';
import { buildGif, type GifBuildOptions, type GifFrameSource } from '../lib/gif-build';
import type { GifEdit } from '../lib/gif-edit';
import { turnedSize } from '../lib/video-crop';
import { compressToTarget, type GifInfo, type GifSettings } from '../lib/gif-target';
import { MediaWasmEngine } from '../lib/wasm-client';

export type GifWorkerRequest = { wasmUrl: string } & (
  | { type: 'inspect'; buffer: ArrayBuffer }
  | { type: 'compress'; buffer: ArrayBuffer; settings: GifSettings }
  | { type: 'target'; buffer: ArrayBuffer; targetBytes: number; frameStep: number }
  | { type: 'build'; frames: GifFrameSource[]; options: GifBuildOptions }
  | { type: 'edit'; buffer: ArrayBuffer; edit: GifEdit }
  /** 每收到一次 `next` 就送出一格，不會一次佔用太多記憶體。 */
  | { type: 'frames'; buffer: ArrayBuffer; edit: GifEdit }
);

export type GifWorkerResponse =
  | { type: 'inspected'; info: GifInfo }
  /** 壓縮時是第幾次嘗試，合成時是完成了幾格。 */
  | { type: 'progress'; count: number }
  | { type: 'frame'; image: ImageData; delay: number; count: number }
  | { type: 'end' }
  | { type: 'edited'; buffer: ArrayBuffer; info: GifInfo }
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
    if (request.type === 'edit') {
      const bytes = engine.editGif(source, request.edit);
      const buffer = bytes.buffer as ArrayBuffer;
      post({ type: 'edited', buffer, info: engine.inspectGif(bytes) }, [buffer]);
      return;
    }
    const sourceInfo = engine.inspectGif(source);
    if (request.type === 'frames') {
      const { width } = turnedSize(request.edit.area ?? sourceInfo, request.edit.turn.rotation);
      const frames = engine.gifFrames(source, request.edit);
      const next = () => {
        try {
          const frame = frames.next();
          if (frame.done) return post({ type: 'end' });
          const { pixels, delay, count } = frame.value;
          const image = new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer), width);
          post({ type: 'frame', image, delay, count }, [image.data.buffer]);
        } catch (failure) {
          post({ type: 'error', message: errorMessage(failure, '無法處理這個 GIF，請重試') });
        }
      };
      ctx.onmessage = next;
      next();
      return;
    }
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
