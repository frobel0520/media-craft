import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import type { PdfEditRequest, PdfEditResponse } from '../lib/pdf-limits';
import type { PdfPreview } from '../lib/pdf-preview';
import { saveFile, type Deliver } from '../lib/save-file';

export type PdfSource = { file: File; preview: PdfPreview };

interface Job {
  /** 接在檔名後面，例如「signed」。 */
  suffix: string;
  /** 做到一半失敗時的說明。 */
  failed: string;
  done: string | ((result: Extract<PdfEditResponse, { ok: true }>) => string);
  /** 沒有指定就下載。 */
  deliver?: Deliver;
}

/** 開啟一份 PDF、逐頁預覽，改好後按一次就下載，或交給其他工具；簽名、頁碼與浮水印共用。 */
export function usePdfEditor({ fontNames = false }: { /** 要用字型的名稱判斷粗體與襯線。 */ fontNames?: boolean } = {}) {
  const [source, setSource] = useState<PdfSource | null>(null);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  /** 0–100；沒有在輸出時是 null。 */
  const [progress, setProgress] = useState<number | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const open = useRef<PdfPreview | null>(null);
  const worker = useRef<Worker | null>(null);
  /** 每次輸出加一；還在準備資料時就取消的，準備好也不再開始。 */
  const run = useRef(0);
  /** 準備資料要花時間時，取消後立刻停下來。 */
  const preparing = useRef<AbortController | null>(null);

  function stop() {
    run.current++;
    preparing.current?.abort();
    worker.current?.terminate();
    worker.current = null;
    setProgress(null);
  }

  useEffect(() => () => {
    run.current++;
    preparing.current?.abort();
    worker.current?.terminate();
    open.current?.close();
  }, []);

  function fail(message: string) {
    stop();
    setError(message);
  }

  return {
    source, page, loading, progress, status, error, saving: progress !== null, setPage, setError,
    /** 設定改了，先前的說明不再適用。 */
    touch() {
      setStatus('');
      setError('');
    },
    async openFile(file: File, onOpen?: (preview: PdfPreview) => void) {
      setLoading(true);
      setError('');
      try {
        const { openPdfPreview } = await import('../lib/pdf-preview');
        const preview = await openPdfPreview(file, true, fontNames);
        open.current?.close();
        open.current = preview;
        setSource({ file, preview });
        setPage(0);
        setStatus('');
        onOpen?.(preview);
      } catch (failure) {
        setError(errorMessage(failure, '無法讀取 PDF，請重試'));
      } finally {
        setLoading(false);
      }
    },
    /** `prepare` 組出要做的事；圖片等資料可以在這時才讀，並用 `report`（0–100）回報進度。 */
    async download({ file }: PdfSource, { suffix, failed, done, deliver }: Job, prepare: (report: (percent: number) => void, signal: AbortSignal) => PdfEditRequest | Promise<PdfEditRequest>) {
      const current = ++run.current;
      const { signal } = preparing.current = new AbortController();
      setProgress(0);
      setStatus('');
      setError('');
      try {
        const request = await prepare((percent) => { if (!signal.aborted) setProgress(Math.round(percent)); }, signal);
        if (run.current !== current) return;
        const running = new Worker(new URL('../workers/pdf.worker.ts', import.meta.url), { type: 'module' });
        worker.current = running;
        running.onmessage = ({ data }: MessageEvent<PdfEditResponse>) => {
          if (data.ok === null) {
            setProgress(data.total ? Math.round((data.done / data.total) * 100) : 0);
            return;
          }
          if (!data.ok) {
            fail(data.error);
            return;
          }
          stop();
          const output = new File([data.buffer], file.name.replace(/(\.pdf)?$/i, `-${suffix}.pdf`), { type: 'application/pdf' });
          if (deliver) return deliver(output);
          saveFile(output);
          setStatus(typeof done === 'string' ? done : done(data));
        };
        running.onerror = running.onmessageerror = () => fail(`${failed}，檔案可能太大或已損壞`);
        running.postMessage(request);
      } catch {
        if (run.current === current) fail(`${failed}，請重新整理頁面後再試`);
      }
    },
    cancel() {
      stop();
      setStatus('已取消');
    },
  };
}
