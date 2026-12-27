import type { NoiseRequest, NoiseResponse } from '../workers/noise.worker';
import type { Size } from './crop-box';
import { splitBands, type Band } from './video-noise-plan';
import { videoWasmUrl } from './wasm-url';

const MOST_WORKERS = 4;

/** 一個 Worker 負責一段；一次只問一件事。 */
class Part {
  private readonly worker = new Worker(new URL('../workers/noise.worker.ts', import.meta.url), { type: 'module' });

  constructor(readonly band: Band) {}

  ask<T extends NoiseResponse>(request: NoiseRequest, transfer: Transferable[] = []): Promise<T> {
    return new Promise((resolve, reject) => {
      this.worker.onmessage = ({ data }: MessageEvent<NoiseResponse>) => ('error' in data ? reject(new Error(data.error)) : resolve(data as T));
      this.worker.onerror = () => reject(new Error('處理畫面時發生錯誤，請重試，或改選較小的尺寸'));
      this.worker.postMessage(request, transfer);
    });
  }

  close() {
    this.worker.terminate();
  }
}

/** 依時間順序一格一格去雜訊；每一格都會用到前面處理好的結果。用完要 `close`。 */
export class FrameCleaner {
  private constructor(private readonly size: Size, private readonly parts: readonly Part[]) {}

  static async open(size: Size): Promise<FrameCleaner> {
    // 留一個核心給解碼與編碼。
    const workers = Math.max(1, Math.min(MOST_WORKERS, (navigator.hardwareConcurrency || 2) - 1));
    const cleaner = new FrameCleaner(size, splitBands(size.height, workers).map((band) => new Part(band)));
    try {
      const wasmUrl = videoWasmUrl();
      await Promise.all(cleaner.parts.map((part) => part.ask({ type: 'begin', wasmUrl, width: size.width, height: part.band.to - part.band.from })));
    } catch (failure) {
      cleaner.close();
      throw failure;
    }
    return cleaner;
  }

  /** `frame` 的大小要和開始時相同，不會被改動。 */
  async clean(frame: ImageData, strength: number): Promise<ImageData> {
    const line = this.size.width * 4;
    const found = await Promise.all(this.parts.map((part) => {
      const pixels = frame.data.slice(part.band.from * line, part.band.to * line);
      return part.ask<{ noise: Float32Array<ArrayBuffer> }>({ type: 'look', pixels }, [pixels.buffer]);
    }));
    // 每一段用同樣的雜訊大小，接縫才看不出來。
    const noise = new Float32Array(found[0]!.noise.length);
    for (const part of found) part.noise.forEach((value, index) => { noise[index]! += value; });
    const cleaned = new ImageData(this.size.width, this.size.height);
    await Promise.all(this.parts.map(async (part) => {
      const { top, bottom, from } = part.band;
      const { pixels } = await part.ask<{ pixels: Uint8ClampedArray<ArrayBuffer> }>({ type: 'clean', noise, strength, from: (top - from) * line, to: (bottom - from) * line });
      cleaned.data.set(pixels, top * line);
    }));
    return cleaned;
  }

  close() {
    for (const part of this.parts) part.close();
  }
}
