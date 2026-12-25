import { errorMessage } from '../lib/error-message';
import { compressPdf } from '../lib/pdf-compress';
import { cropPdf } from '../lib/pdf-crop';
import { drawPdf } from '../lib/pdf-draw';
import { arrangePdf, composePdf, splitPdf } from '../lib/pdf-files';
import { flattenPdf } from '../lib/pdf-flatten';
import { grayPdf } from '../lib/pdf-gray';
import { readPdfInfo, setPdfInfo } from '../lib/pdf-info';
import type { PdfCompressRequest, PdfCompressResponse, PdfEditRequest, PdfEditResponse, PdfInfoRequest, PdfInfoResponse, PdfPicturesRequest, PdfPicturesResponse, PdfRequest, PdfResponse, PdfSplitRequest, PdfSplitResponse } from '../lib/pdf-limits';
import { markPdf } from '../lib/pdf-marks';
import { sheetPdf } from '../lib/pdf-nup';
import { findPictures } from '../lib/pdf-pictures';
import { protectPdf } from '../lib/pdf-protect';
import { redactPdf } from '../lib/pdf-redact';
import { resizePdf } from '../lib/pdf-resize';
import { stampPdf } from '../lib/pdf-stamp';
import { MediaWasmEngine } from '../lib/wasm-client';

async function mergeFiles({ inputs, even, size, wasmUrl }: Extract<PdfRequest, { type: 'merge' }>, onProgress: (done: number, total: number) => void) {
  const engine = inputs.some(({ picture }) => picture) ? await MediaWasmEngine.load(wasmUrl) : null;
  return composePdf(inputs, { even, size, strip: engine ? (bytes) => engine.stripMetadata(bytes) : undefined, onProgress });
}

self.onmessage = async ({ data }: MessageEvent<PdfRequest | PdfCompressRequest | PdfSplitRequest | PdfPicturesRequest | PdfInfoRequest | PdfEditRequest>) => {
  try {
    if (data.type === 'compress') {
      const progress = (done: number, total: number) => self.postMessage({ ok: null, done, total } satisfies PdfCompressResponse);
      const compressed = await compressPdf(data.file, data.goal, progress);
      self.postMessage({ ok: true, ...compressed } satisfies PdfCompressResponse, { transfer: [compressed.buffer] });
      return;
    }
    if (data.type === 'split') {
      const buffers = await splitPdf(data.file, data.parts, (done, total) => self.postMessage({ ok: null, done, total } satisfies PdfSplitResponse));
      self.postMessage({ ok: true, buffers } satisfies PdfSplitResponse, { transfer: buffers });
      return;
    }
    if (data.type === 'pictures') {
      const found = await findPictures(data.file, (done, total) => self.postMessage({ ok: null, done, total } satisfies PdfPicturesResponse));
      const buffers = [found.sheets, ...found.pictures.map(({ source }) => source)].filter((each) => each instanceof ArrayBuffer);
      self.postMessage({ ok: true, ...found } satisfies PdfPicturesResponse, { transfer: buffers });
      return;
    }
    if (data.type === 'read-info') {
      self.postMessage({ ok: true, info: await readPdfInfo(data.file) } satisfies PdfInfoResponse);
      return;
    }
    const editing = (done: number, total: number) => self.postMessage({ ok: null, done, total } satisfies PdfEditResponse);
    const result = data.type === 'merge'
      ? await mergeFiles(data, editing)
      : data.type === 'arrange'
        ? await arrangePdf(data.files, data.pages)
        : data.type === 'stamp'
          ? await stampPdf(data.file, data.images, data.stamps)
          : data.type === 'mark'
            ? await markPdf(data.file, data.mark, editing)
            : data.type === 'redact'
              ? await redactPdf(data.file, data.pages)
              : data.type === 'protect'
                ? await protectPdf(data.file, data.password, editing)
                : data.type === 'sheets'
                  ? await sheetPdf(data.file, data.plan, editing)
                  : data.type === 'crop'
                    ? await cropPdf(data.file, data.boxes)
                    : data.type === 'paper'
                      ? await resizePdf(data.file, data.options)
                      : data.type === 'draw'
                        ? await drawPdf(data.file, data.items, data.fixed)
                        : data.type === 'info'
                          ? await setPdfInfo(data.file, data.texts, data.wipe)
                          : data.type === 'gray'
                            ? await grayPdf(data.file, editing)
                            : await flattenPdf(data.file, data.options);
    const response: PdfResponse = { ok: true, ...result };
    self.postMessage(response, { transfer: [result.buffer] });
  } catch (error) {
    const response: PdfResponse = {
      ok: false,
      error: errorMessage(error, '無法產生 PDF，請重試'),
    };
    self.postMessage(response);
  }
};
