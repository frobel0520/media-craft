/// <reference lib="webworker" />

import { CODE_READ_SIDE, readCodes, type FoundCode } from '../lib/code-read';
import { errorMessage } from '../lib/error-message';
import { toGray } from '../lib/gray-image';
import { readPixels } from '../lib/photo-pixels';

export type CodeRequest = { file: File; wasmUrl: string };
/** 四個角的位置是寬與高的比例，0 到 1；`done` 之前還可能找到更多。 */
export type CodeResponse = { codes: FoundCode[]; done: boolean } | { error: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: CodeResponse) => ctx.postMessage(message);

ctx.onmessage = async ({ data: { file, wasmUrl } }: MessageEvent<CodeRequest>) => {
  try {
    const { photo } = await readPixels(file, wasmUrl, CODE_READ_SIDE);
    const place = ({ x, y }: { x: number; y: number }) => ({ x: x / photo.width, y: y / photo.height });
    const send = (codes: FoundCode[], done: boolean) => post({ codes: codes.map((code) => ({ ...code, corners: code.corners.map(place) as unknown as FoundCode['corners'] })), done });
    send(readCodes(toGray(photo), (codes) => send(codes, false)), true);
  } catch (failure) {
    post({ error: errorMessage(failure, '無法讀取這張圖片') });
  }
};
