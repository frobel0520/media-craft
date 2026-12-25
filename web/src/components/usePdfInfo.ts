import { useEffect, useState } from 'react';
import type { PdfInfo, PdfInfoRequest, PdfInfoResponse } from '../lib/pdf-limits';
import type { PdfSource } from './usePdfEditor';

/** 開啟檔案後，在背景讀出文件資訊與註解數量。還沒讀完時是 null。 */
export function usePdfInfo(source: PdfSource | null, fail: (message: string) => void): PdfInfo | null {
  const [read, setRead] = useState<{ source: PdfSource; info: PdfInfo } | null>(null);
  useEffect(() => {
    if (!source) return;
    const worker = new Worker(new URL('../workers/pdf.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<PdfInfoResponse>) => {
      worker.terminate();
      if (data.ok) setRead({ source, info: data.info });
      else fail(data.error);
    };
    worker.onerror = worker.onmessageerror = () => {
      worker.terminate();
      fail('無法讀取這份 PDF，檔案可能太大或已損壞');
    };
    worker.postMessage({ type: 'read-info', file: source.file } satisfies PdfInfoRequest);
    return () => worker.terminate();
  }, [source]);
  return read && read.source === source ? read.info : null;
}
