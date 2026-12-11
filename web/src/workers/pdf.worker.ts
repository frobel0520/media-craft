import { composePdf } from '../lib/pdf-files';
import { composeImagePdf } from '../lib/pdf-images';
import type { PdfRequest, PdfResponse } from '../lib/pdf-limits';

self.onmessage = async ({ data }: MessageEvent<PdfRequest>) => {
  try {
    const result = data.type === 'images'
      ? await composeImagePdf(data.files, data.size, data.wasmUrl)
      : await composePdf(data.inputs);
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
