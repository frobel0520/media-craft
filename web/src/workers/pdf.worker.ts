import { errorMessage } from '../lib/error-message';
import { readOutline, setBookmarks } from '../lib/pdf-bookmark-edit';
import { compressPdf } from '../lib/pdf-compress';
import { cropPdf } from '../lib/pdf-crop';
import { drawPdf } from '../lib/pdf-draw';
import { arrangePdf, composePdf, splitPdf } from '../lib/pdf-files';
import { flattenPdf } from '../lib/pdf-flatten';
import { grayPdf } from '../lib/pdf-gray';
import { halvePdf } from '../lib/pdf-halve';
import { readPdfInfo, setPdfInfo } from '../lib/pdf-info';
import type { PdfCompressRequest, PdfCompressResponse, PdfEditRequest, PdfEditResponse, PdfInfoRequest, PdfInfoResponse, PdfLockRequest, PdfLockResponse, PdfOutlineRequest, PdfOutlineResponse, PdfPicturesRequest, PdfPicturesResponse, PdfRequest, PdfResponse, PdfSplitRequest, PdfSplitResponse } from '../lib/pdf-limits';
import { markPdf } from '../lib/pdf-marks';
import { sheetPdf } from '../lib/pdf-nup';
import { findPictures } from '../lib/pdf-pictures';
import { protectPdf } from '../lib/pdf-protect';
import { redactPdf } from '../lib/pdf-redact';
import { resizePdf } from '../lib/pdf-resize';
import { seamPdf } from '../lib/pdf-seam';
import { sideBySidePdf } from '../lib/pdf-side-by-side';
import { stampPdf } from '../lib/pdf-stamp';
import { tilePdf } from '../lib/pdf-tiles';
import { readPdfLock, unlockPdf } from '../lib/pdf-unlock';
import { MediaWasmEngine } from '../lib/wasm-client';

async function mergeFiles({ inputs, even, titles, size, wasmUrl }: Extract<PdfRequest, { type: 'merge' }>, onProgress: (done: number, total: number) => void) {
  const engine = inputs.some(({ picture }) => picture) ? await MediaWasmEngine.load(wasmUrl) : null;
  return composePdf(inputs, { even, titles, size, strip: engine ? (bytes) => engine.stripMetadata(bytes) : undefined, onProgress });
}

function makePdf(data: PdfRequest | PdfEditRequest, onProgress: (done: number, total: number) => void) {
  switch (data.type) {
    case 'merge': return mergeFiles(data, onProgress);
    case 'arrange': return arrangePdf(data.files, data.pages);
    case 'unlock': return unlockPdf(data.file, data.password, onProgress);
    case 'stamp': return stampPdf(data.file, data.images, data.stamps);
    case 'seam': return seamPdf(data.file, data.image, data.options);
    case 'mark': return markPdf(data.file, data.mark, onProgress);
    case 'redact': return redactPdf(data.file, data.pages);
    case 'protect': return protectPdf(data.file, data.password, onProgress);
    case 'sheets': return sheetPdf(data.file, data.plan, onProgress);
    case 'poster': return tilePdf(data.file, data.posters, data.guides, onProgress);
    case 'crop': return cropPdf(data.file, data.boxes);
    case 'halve': return halvePdf(data.file, data.plan);
    case 'paper': return resizePdf(data.file, data.options);
    case 'draw': return drawPdf(data.file, data.items, data.fixed);
    case 'info': return setPdfInfo(data.file, data.texts, data.wipe);
    case 'gray': return grayPdf(data.file, onProgress);
    case 'bookmarks': return setBookmarks(data.file, data.rows, data.show);
    case 'compare': return sideBySidePdf(data.file, data.other, data.plan, onProgress);
    case 'flatten': return flattenPdf(data.file, data.options);
  }
}

self.onmessage = async ({ data }: MessageEvent<PdfRequest | PdfCompressRequest | PdfSplitRequest | PdfPicturesRequest | PdfInfoRequest | PdfLockRequest | PdfOutlineRequest | PdfEditRequest>) => {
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
    if (data.type === 'read-lock') {
      self.postMessage({ ok: true, lock: await readPdfLock(data.file) } satisfies PdfLockResponse);
      return;
    }
    if (data.type === 'read-outline') {
      self.postMessage({ ok: true, ...await readOutline(data.file) } satisfies PdfOutlineResponse);
      return;
    }
    const result = await makePdf(data, (done, total) => self.postMessage({ ok: null, done, total } satisfies PdfEditResponse));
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
