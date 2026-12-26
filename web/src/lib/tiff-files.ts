import type { TiffRequest, TiffResponse, TiffResult } from '../workers/tiff.worker';
import { errorMessage } from './error-message';
import { isTiff, listNames } from './file-accept';
import { currentWasmUrl } from './wasm-url';

const MAX_BYTES = 100 * 1024 * 1024;

const PROBLEMS = {
  damaged: '內容不完整，打不開。',
  large: '超過 1 億像素，太大了。',
  packing: '用了少見的壓縮方式，打不開。可以在原本的軟體另存成 LZW 或不壓縮。',
  colours: '用了少見的色彩格式，打不開。可以在原本的軟體改成 RGB 的 8 或 16 位元再存一次。',
};

export interface OpenedTiffs {
  /** 其他檔案原樣留著，順序不變；一頁一張圖。 */
  files: File[];
  /** 換了什麼、少了什麼，給使用者看的說明。 */
  notes: string[];
  problems: string[];
}

function run(request: TiffRequest, onProgress: (share: number) => void): Promise<TiffResult> {
  const worker = new Worker(new URL('../workers/tiff.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<TiffResult>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<TiffResponse>) => {
      if ('progress' in data) onProgress(data.progress);
      else if ('result' in data) resolve(data.result);
      else reject(new Error(data.error));
    };
    worker.onerror = () => reject(new Error('工具載入失敗，請檢查網路後再試一次。'));
    worker.postMessage(request);
  }).finally(() => worker.terminate());
}

/** 把 TIFF 換成一般圖片，之後每個工具都能處理。`multiple` 是 false 時只用第一頁。 */
export async function openTiffs(files: readonly File[], multiple: boolean, onProgress: (percent: number) => void = () => {}): Promise<OpenedTiffs> {
  const ready: File[] = [];
  const problems: string[] = [];
  const notes: string[] = [];
  const single: File[] = [];
  const printed: File[] = [];
  const total = files.filter(isTiff).length;
  let done = 0;
  for (const file of files) {
    if (!isTiff(file)) {
      ready.push(file);
      continue;
    }
    const quoted = `「${file.name}」`;
    try {
      if (file.size > MAX_BYTES) throw new Error('超過 100 MB，太大了。');
      const { pages, pageCount, cmyk } = await run({ file, firstOnly: !multiple, wasmUrl: currentWasmUrl() }, (share) => onProgress(Math.floor((100 * (done + share)) / total)));
      const readable = pages.filter((page) => page instanceof Blob);
      if (readable.length === 0) throw new Error(typeof pages[0] === 'string' ? PROBLEMS[pages[0]] : '不是 TIFF，或檔案已經損壞。');
      const base = file.name.replace(/\.[^.]+$/, '') || 'image';
      const digits = String(pages.length).length;
      for (const [index, page] of pages.entries()) {
        if (!(page instanceof Blob)) {
          problems.push(`${quoted}的第 ${index + 1} 頁${PROBLEMS[page]}`);
          continue;
        }
        const number = pages.length > 1 ? `-${String(index + 1).padStart(digits, '0')}` : '';
        ready.push(new File([page], `${base}${number}.${page.type === 'image/jpeg' ? 'jpg' : 'png'}`, { type: page.type, lastModified: file.lastModified }));
      }
      if (pageCount === 1) single.push(file);
      else notes.push(multiple ? `${quoted}有 ${pageCount} 頁，一頁換成一張圖片。` : `${quoted}有 ${pageCount} 頁，這裡只用第 1 頁。`);
      if (cmyk) printed.push(file);
    } catch (failure) {
      problems.push(`${quoted}${errorMessage(failure, '讀不到內容，檔案可能損壞或太大。')}`);
    }
    done++;
  }
  if (single.length) notes.unshift(`已把${listNames(single)}換成網頁能處理的圖片。`);
  if (printed.length) notes.push(`${listNames(printed)}是印刷用的 CMYK，顏色和印出來的會有些不同。`);
  return { files: ready, notes, problems };
}
