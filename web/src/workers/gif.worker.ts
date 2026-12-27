/// <reference lib="webworker" />

import { errorMessage } from '../lib/error-message';
import { buildGif, type GifBuildOptions, type GifFrameSource } from '../lib/gif-build';
import type { GifEdit } from '../lib/gif-edit';
import { editedFrames, editedSize, narrowed, retimed, shrunk } from '../lib/moving-edit';
import { inspectMoving, type MovingInfo, type MovingKind } from '../lib/moving-image';
import { FINE_QUALITY, openWriter, SMALL_QUALITY, writeMoving, type MovingOutput, type WebpQuality } from '../lib/moving-write';
import { compressToTarget, type GifInfo, type GifSettings } from '../lib/gif-target';
import { MediaWasmEngine } from '../lib/wasm-client';

export interface MovingSave {
  target: MovingKind;
  /** 只用在 WebP。 */
  quality: WebpQuality;
  /** 連沒有改到的畫面也要重新壓縮。 */
  resave: boolean;
  /** 最寬多少；null 是不縮小。 */
  width: number | null;
}

export type GifWorkerRequest = { wasmUrl: string } & (
  | { type: 'inspect'; buffer: ArrayBuffer }
  | { type: 'compress'; buffer: ArrayBuffer; settings: GifSettings }
  | { type: 'target'; buffer: ArrayBuffer; targetBytes: number; frameStep: number }
  | { type: 'build'; frames: GifFrameSource[]; options: GifBuildOptions }
  | { type: 'edit'; buffer: ArrayBuffer; edit: GifEdit; save: MovingSave }
  /** 每收到一次 `next` 就送出一格，不會一次佔用太多記憶體。 */
  | { type: 'frames'; buffer: ArrayBuffer; edit: GifEdit }
  /** 之後每次收到一格畫面就存起來，收到 null 時完成。 */
  | { type: 'write'; output: MovingOutput & { target: 'gif' | 'webp' } }
);

/** 寫入時依序送來的每一格。 */
export type GifWorkerFrame = { pixels: ArrayBuffer; ms: number } | null;

export type GifWorkerResponse =
  | { type: 'inspected'; info: MovingInfo }
  /** 壓縮時是第幾次嘗試，合成與寫入時是完成了幾格，編輯時是百分比。 */
  | { type: 'progress'; count: number }
  | { type: 'frame'; image: ImageData; ms: number; count: number }
  | { type: 'end' }
  | { type: 'edited'; buffer: ArrayBuffer; info: MovingInfo }
  | { type: 'built'; buffer: ArrayBuffer; info: GifInfo }
  | { type: 'compressed'; buffer: ArrayBuffer; info: GifInfo; settings: GifSettings; reached: boolean }
  | { type: 'error'; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: GifWorkerResponse, transfer: Transferable[] = []) => ctx.postMessage(message, transfer);

const fail = (failure: unknown) => post({ type: 'error', message: errorMessage(failure, '無法處理這張動圖，請重試') });
const send = (engine: MediaWasmEngine, bytes: Uint8Array<ArrayBuffer>) => post({ type: 'edited', buffer: bytes.buffer, info: inspectMoving(engine, bytes) }, [bytes.buffer]);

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
    if (request.type === 'write') {
      const writer = openWriter(engine, request.output);
      let count = 0;
      ctx.onmessage = async ({ data }: MessageEvent<GifWorkerFrame>) => {
        try {
          if (data) {
            await writer.add({ pixels: new Uint8ClampedArray(data.pixels), ms: data.ms });
            post({ type: 'progress', count: ++count });
          } else send(engine, await writer.finish());
        } catch (failure) {
          fail(failure);
        }
      };
      post({ type: 'progress', count });
      return;
    }
    const source = new Uint8Array(request.buffer);
    if (request.type === 'edit') {
      const { edit, save: { target, quality, resave, width } } = request;
      const info = inspectMoving(engine, source);
      const whole = editedSize(info, edit);
      const size = narrowed(whole, width);
      const smaller = size.width < whole.width;
      if (target === info.kind && !smaller) {
        const bytes = info.kind === 'gif' ? engine.editGif(source, edit) as Uint8Array<ArrayBuffer> : resave ? null : retimed(source, info.kind, edit);
        if (bytes) return send(engine, bytes);
      }
      const frames = () => (smaller ? shrunk(editedFrames(engine, source, edit), whole, size) : editedFrames(engine, source, edit));
      // 加速時可能略過幾格，只影響進度。
      const count = (edit.frames ? edit.frames.end - edit.frames.first : info.frames) * (edit.order === 'both' ? 2 : 1);
      return send(engine, await writeMoving(engine, { target, quality: quality === 'exact' ? null : info.lossy ? FINE_QUALITY : SMALL_QUALITY, size, plays: info.plays }, count, frames, (percent) => post({ type: 'progress', count: percent })));
    }
    if (request.type === 'frames') {
      const { width } = editedSize(inspectMoving(engine, source), request.edit);
      const frames = editedFrames(engine, source, request.edit);
      const next = async () => {
        try {
          const frame = await frames.next();
          if (frame.done) return post({ type: 'end' });
          const { pixels, ms, count } = frame.value;
          post({ type: 'frame', image: new ImageData(pixels, width), ms, count }, [pixels.buffer]);
        } catch (failure) {
          fail(failure);
        }
      };
      ctx.onmessage = next;
      return next();
    }
    if (request.type === 'inspect') {
      post({ type: 'inspected', info: inspectMoving(engine, source) });
      return;
    }
    const sourceInfo = engine.inspectGif(source);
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
    fail(failure);
  }
};
