import { composePdf } from '../lib/pdf-files';
import type { PdfInput, PdfResponse } from '../lib/pdf-limits';

self.onmessage = async ({ data }: MessageEvent<PdfInput[]>) => {
  try {
    const result = await composePdf(data);
    const response: PdfResponse = { ok: true, ...result };
    self.postMessage(response, { transfer: [result.buffer] });
  } catch (error) {
    const response: PdfResponse = {
      ok: false,
      error: error instanceof Error ? error.message : '無法匯出 PDF',
    };
    self.postMessage(response);
  }
};
