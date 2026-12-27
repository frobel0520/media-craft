/// <reference lib="webworker" />

import { errorMessage } from '../lib/error-message';
import { loadInks } from '../lib/print-inks';
import { readTiffPage } from '../lib/tiff-pages';
import { MediaWasmEngine, type TiffProblem } from '../lib/wasm-client';

/** `firstOnly`：只要第一頁，用在一次只處理一張圖的工具。 */
export interface TiffRequest {
  file: File;
  firstOnly: boolean;
  wasmUrl: string;
}
export interface TiffResult {
  /** 依頁序；讀不出來的頁是原因。 */
  pages: Array<Blob | TiffProblem['problem']>;
  /** 檔案裡總共有幾頁。 */
  pageCount: number;
  cmyk: boolean;
}
export type TiffResponse = { progress: number } | { result: TiffResult } | { error: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

async function read({ file, firstOnly, wasmUrl }: TiffRequest): Promise<TiffResult> {
  const [engine, bytes] = await Promise.all([MediaWasmEngine.load(wasmUrl), file.arrayBuffer().then((buffer) => new Uint8Array(buffer))]);
  const tiff = engine.openTiff(bytes);
  const chosen = firstOnly ? tiff.pages.slice(0, 1) : tiff.pages;
  const pages: TiffResult['pages'] = [];
  for (const [index, page] of chosen.entries()) {
    pages.push('problem' in page ? page.problem : await readTiffPage(tiff, index, page, bytes, loadInks).catch(() => 'damaged' as const));
    ctx.postMessage({ progress: (index + 1) / chosen.length } satisfies TiffResponse);
  }
  return { pages, pageCount: tiff.pages.length, cmyk: chosen.some((page) => 'cmyk' in page && page.cmyk) };
}

ctx.onmessage = ({ data }: MessageEvent<TiffRequest>) => {
  read(data).then(
    (result) => ctx.postMessage({ result } satisfies TiffResponse),
    (failure: unknown) => ctx.postMessage({ error: errorMessage(failure, '讀不到內容，檔案可能損壞或太大。') } satisfies TiffResponse),
  );
};
