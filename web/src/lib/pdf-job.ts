import type { PdfRequest, PdfResponse } from './pdf-limits';

/** 在背景產生一份 PDF。`signal` 取消時立刻停下來。 */
export function runPdf(request: PdfRequest, signal: AbortSignal, onProgress?: (percent: number) => void): Promise<Extract<PdfResponse, { ok: true }>> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('../workers/pdf.worker.ts', import.meta.url), { type: 'module' });
    const stop = (finish: () => void) => {
      worker.terminate();
      signal.removeEventListener('abort', cancel);
      finish();
    };
    const cancel = () => stop(() => reject(signal.reason));
    signal.addEventListener('abort', cancel);
    worker.onmessage = ({ data }: MessageEvent<PdfResponse | { ok: null; done: number; total: number }>) => {
      if (data.ok === null) onProgress?.(Math.round((data.done / data.total) * 100));
      else if (data.ok) stop(() => resolve(data));
      else stop(() => reject(new Error(data.error)));
    };
    worker.onerror = worker.onmessageerror = () => stop(() => reject(new Error('無法產生 PDF，檔案可能太大或已損壞')));
    worker.postMessage(request);
  });
}
