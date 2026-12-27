/// <reference lib="webworker" />

import { errorMessage } from '../lib/error-message';
import { encodeLosslessPng } from '../lib/png';
import { loadInks } from '../lib/print-inks';
import { PsdError, readPsd, type PsdProblem } from '../lib/psd';
import { addPngProfile } from '../lib/tiff-pages';

export interface PsdRequest {
  file: File;
}
export type PsdResponse = { progress: number } | { result: { picture: Blob; cmyk: boolean } } | { problem: PsdProblem } | { error: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const answer = (response: PsdResponse) => ctx.postMessage(response);

async function read({ file }: PsdRequest): Promise<void> {
  const { pixels, width, height, cmyk, profile } = await readPsd(file, loadInks, (share) => answer({ progress: share * 0.4 }));
  const png = await encodeLosslessPng(pixels, { width, height });
  answer({ result: { picture: new Blob([profile ? await addPngProfile(png, profile) : png], { type: 'image/png' }), cmyk } });
}

ctx.onmessage = ({ data }: MessageEvent<PsdRequest>) => {
  read(data).catch((failure: unknown) => answer(failure instanceof PsdError ? { problem: failure.problem } : { error: errorMessage(failure, '讀不到內容，檔案可能損壞或太大。') }));
};
