import type { PdfLock, PdfLockRequest, PdfLockResponse, PdfOutline, PdfOutlineRequest, PdfOutlineResponse, PdfRequest, PdfResponse } from './pdf-limits';

function ask<Response extends { ok: true } | { ok: false; error: string }>(
  request: PdfRequest | PdfLockRequest | PdfOutlineRequest, signal: AbortSignal, crashed: string, onProgress?: (percent: number) => void,
): Promise<Extract<Response, { ok: true }>> {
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
    worker.onmessage = ({ data }: MessageEvent<Response | { ok: null; done: number; total: number }>) => {
      if (data.ok === null) onProgress?.(Math.round((data.done / data.total) * 100));
      else if (data.ok) stop(() => resolve(data as Extract<Response, { ok: true }>));
      else stop(() => reject(new Error(data.error)));
    };
    worker.onerror = worker.onmessageerror = () => stop(() => reject(new Error(crashed)));
    worker.postMessage(request);
  });
}

/** 在背景產生一份 PDF。`signal` 取消時立刻停下來。 */
export const runPdf = (request: PdfRequest, signal: AbortSignal, onProgress?: (percent: number) => void) => (
  ask<PdfResponse>(request, signal, '無法產生 PDF，檔案可能太大或已損壞', onProgress)
);

/** 在背景看一份 PDF 要不要密碼。 */
export const readLock = async (file: File, signal: AbortSignal): Promise<PdfLock> => (
  (await ask<PdfLockResponse>({ type: 'read-lock', file }, signal, '無法讀取這份 PDF，檔案可能太大或已損壞')).lock
);

/** 在背景讀出一份 PDF 的書籤。 */
export const readOutline = (file: File, signal: AbortSignal): Promise<PdfOutline> => (
  ask<PdfOutlineResponse>({ type: 'read-outline', file }, signal, '無法讀取這份 PDF，檔案可能太大或已損壞')
);
