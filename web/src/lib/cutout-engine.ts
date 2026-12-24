import { MODEL_SIDE, type CutoutRequest, type CutoutResponse } from './cutout';

export type CutoutPixels = Exclude<CutoutResponse, { error: string }>;

const TIMEOUT_MS = 90_000;

/** 去背的 Worker。模型只載入一次，可以接著處理好幾張；同一時間只能處理一張。 */
export class CutoutEngine {
  private worker: Worker | null = null;
  private timer = 0;

  /** 停止後不會再有結果，也不會丟出錯誤。 */
  stop(): void {
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = null;
  }

  cut(source: CanvasRenderingContext2D): Promise<CutoutPixels> {
    const { width, height } = source.canvas;
    return new Promise((resolve, reject) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = MODEL_SIDE;
      const small = canvas.getContext('2d', { willReadFrequently: true });
      if (!small) throw new Error('瀏覽器無法處理圖片，請重新整理頁面後再試');
      small.fillStyle = 'white';
      small.fillRect(0, 0, MODEL_SIDE, MODEL_SIDE);
      small.drawImage(source.canvas, 0, 0, MODEL_SIDE, MODEL_SIDE);
      const input = small.getImageData(0, 0, MODEL_SIDE, MODEL_SIDE);
      const photo = source.getImageData(0, 0, width, height);

      const worker = this.worker ??= new Worker(new URL('../workers/cutout.worker.ts', import.meta.url), { type: 'module' });
      const fail = (message: string) => {
        if (this.worker !== worker) return;
        this.stop();
        reject(new Error(message));
      };
      this.timer = window.setTimeout(() => fail('去背太久已停止，請重試'), TIMEOUT_MS);
      worker.onmessage = ({ data }: MessageEvent<CutoutResponse>) => {
        if (this.worker !== worker) return;
        clearTimeout(this.timer);
        if ('error' in data) reject(new Error(data.error));
        else resolve(data);
      };
      worker.onerror = worker.onmessageerror = () => fail('無法去背，請重試；第一次使用需要網路');
      const request: CutoutRequest = { input: input.data, photo: { data: photo.data, width, height } };
      worker.postMessage(request, [input.data.buffer, photo.data.buffer]);
    });
  }
}
