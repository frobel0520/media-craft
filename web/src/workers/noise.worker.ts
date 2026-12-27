/// <reference lib="webworker" />

import type { Size } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';

/** 一段畫面的處理步驟：先開始，之後每一格先送像素量雜訊，再送各段加起來的雜訊拿回清好的像素。 */
export type NoiseRequest =
  | ({ type: 'begin'; wasmUrl: string } & Size)
  | { type: 'look'; pixels: Uint8ClampedArray<ArrayBuffer> }
  /** 只要第 `from` 個到第 `to` 個位元組。 */
  | { type: 'clean'; noise: Float32Array<ArrayBuffer>; strength: number; from: number; to: number };
export type NoiseResponse = { noise: Float32Array<ArrayBuffer> } | { pixels: Uint8ClampedArray<ArrayBuffer> } | { ready: true } | { error: string };

interface CleanerExports {
  memory: WebAssembly.Memory;
  begin(width: number, height: number): number;
  pixels(): number;
  noise(): number;
  noise_len(): number;
  look(): number;
  clean(strength: number): number;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let core: CleanerExports;
let bytes = 0;

async function begin({ wasmUrl, width, height }: Extract<NoiseRequest, { type: 'begin' }>) {
  const response = await fetch(wasmUrl);
  if (!response.ok) throw new Error('工具載入失敗，請檢查網路後重新整理頁面');
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {}).catch(() => {
    throw new Error('這個瀏覽器不能處理影片的雜訊，請更新瀏覽器，或改用電腦版的 Chrome 或 Edge');
  });
  core = instance.exports as unknown as CleanerExports;
  bytes = width * height * 4;
  if (!core.begin(width, height)) throw new Error('影片的尺寸不能處理，請改選其他尺寸');
}

// 記憶體變大時位址不變，但要重新取得，所以每次都拿新的。
const pixels = () => new Uint8ClampedArray(core.memory.buffer, core.pixels(), bytes);
const noise = () => new Float32Array(core.memory.buffer, core.noise(), core.noise_len());

ctx.onmessage = async ({ data }: MessageEvent<NoiseRequest>) => {
  const post = (message: NoiseResponse, transfer: Transferable[] = []) => ctx.postMessage(message, transfer);
  try {
    if (data.type === 'begin') {
      await begin(data);
      post({ ready: true });
    } else if (data.type === 'look') {
      pixels().set(data.pixels);
      if (!core.look()) throw new Error('讀不到這一格畫面');
      const found = noise().slice();
      post({ noise: found }, [found.buffer]);
    } else {
      noise().set(data.noise);
      if (!core.clean(data.strength)) throw new Error('處理不了這一格畫面');
      const cleaned = pixels().slice(data.from, data.to);
      post({ pixels: cleaned }, [cleaned.buffer]);
    }
  } catch (failure) {
    post({ error: errorMessage(failure, '處理畫面時發生錯誤，請重試，或改選較小的尺寸') });
  }
};
