/// <reference lib="webworker" />

import type { Size } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';
import type { CopyLook } from '../lib/id-copy';
import { exportCopy, type CopyCard, type CopyOutput } from '../lib/id-copy-render';
import { readPixels } from '../lib/photo-pixels';
import { detectPaper, type Corners, type Pixels } from '../lib/scan-detect';
import type { ScanLook } from '../lib/scan-flatten';
import { exportScans, renderScan, type ScanPage } from '../lib/scan-render';

export type ScanRequest =
  | { type: 'open'; photo: number; file: File; wasmUrl: string }
  | { type: 'preview'; photo: number; corners: Corners; look: ScanLook; longest: number }
  | { type: 'forget'; photos: number[] }
  | { type: 'export'; pages: ScanPage[]; look: ScanLook; as: 'pdf' | 'jpeg'; wasmUrl: string }
  | { type: 'copy'; cards: CopyCard[]; look: CopyLook; as: CopyOutput; wasmUrl: string };

export type OpenedScan = Size & { corners: Corners | null };
/** `ticket` 是要求的編號；`forget` 不回覆。 */
export type ScanResponse =
  | { ticket: number; done: OpenedScan | Pixels | Blob[] }
  | { ticket: number; count: number }
  | { ticket: number; error: string };

/** 預覽用的照片；夠找出紙邊，二十張也放得下。 */
const PREVIEW_SIDE = 1280;

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: ScanResponse, transfer: Transferable[] = []) => ctx.postMessage(message, transfer);
/** 記住縮小的照片，拖曳控制點時只要送四個角過來。 */
const photos = new Map<number, Pixels>();

ctx.onmessage = async ({ data: { ticket, ...request } }: MessageEvent<ScanRequest & { ticket: number }>) => {
  try {
    if (request.type === 'open') {
      const { photo, original } = await readPixels(request.file, request.wasmUrl, PREVIEW_SIDE);
      photos.set(request.photo, photo);
      post({ ticket, done: { ...original, corners: detectPaper(photo) } });
    } else if (request.type === 'preview') {
      const page = renderScan(photos.get(request.photo)!, request.corners, request.look, request.longest);
      post({ ticket, done: page }, [page.data.buffer]);
    } else if (request.type === 'forget') {
      for (const id of request.photos) photos.delete(id);
    } else if (request.type === 'copy') {
      post({ ticket, done: await exportCopy(request.cards, request.look, request.as, request.wasmUrl, (count) => post({ ticket, count })) });
    } else {
      post({ ticket, done: await exportScans(request.pages, request.look, request.as, request.wasmUrl, (count) => post({ ticket, count })) });
    }
  } catch (failure) {
    post({ ticket, error: errorMessage(failure, request.type === 'open' ? '無法讀取這張圖片' : request.type === 'copy' ? '無法產生證件影本，請重試' : '無法產生掃描檔，請重試') });
  }
};
