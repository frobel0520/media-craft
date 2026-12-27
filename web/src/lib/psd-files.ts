import type { PsdRequest, PsdResponse } from '../workers/psd.worker';
import { errorMessage } from './error-message';
import { isPsd, listNames } from './file-accept';
import type { PsdProblem } from './psd';
import type { OpenedTiffs } from './tiff-files';

const PROBLEMS: Record<PsdProblem, string> = {
  unknown: '不是 PSD，或檔案已經損壞。',
  damaged: '內容不完整，打不開。',
  large: '超過 1 億像素，太大了。',
  packing: '用了少見的壓縮方式，打不開。',
  colours: '用了少見的色彩格式，打不開。可以在原本的軟體改成 RGB 再存一次。',
  layers: '只存了圖層，沒有存合併後的畫面。在 Photoshop 存檔時勾選「最大化相容性」就能打開。',
};

type Result = Extract<PsdResponse, { result: unknown }>['result'];

function run(request: PsdRequest, onProgress: (share: number) => void): Promise<Result> {
  const worker = new Worker(new URL('../workers/psd.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Result>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<PsdResponse>) => {
      if ('progress' in data) onProgress(data.progress);
      else if ('result' in data) resolve(data.result);
      else reject(new Error('problem' in data ? PROBLEMS[data.problem] : data.error));
    };
    worker.onerror = () => reject(new Error('工具載入失敗，請檢查網路後再試一次。'));
    worker.postMessage(request);
  }).finally(() => worker.terminate());
}

/** 把 PSD 與 PSB 換成 PNG，之後每個工具都能處理；其他檔案原樣留著。 */
export async function openPsds(files: readonly File[], onProgress: (percent: number) => void = () => {}): Promise<OpenedTiffs> {
  const ready: File[] = [];
  const problems: string[] = [];
  const opened: File[] = [];
  const printed: File[] = [];
  const total = files.filter(isPsd).length;
  let done = 0;
  for (const file of files) {
    if (!isPsd(file)) {
      ready.push(file);
      continue;
    }
    try {
      const { picture, cmyk } = await run({ file }, (share) => onProgress(Math.floor((100 * (done + share)) / total)));
      ready.push(new File([picture], `${file.name.replace(/\.[^.]+$/, '') || 'image'}.png`, { type: picture.type, lastModified: file.lastModified }));
      opened.push(file);
      if (cmyk) printed.push(file);
    } catch (failure) {
      problems.push(`「${file.name}」${errorMessage(failure, '讀不到內容，檔案可能損壞或太大。')}`);
    }
    done++;
  }
  const notes = [
    ...(opened.length ? [`已把${listNames(opened)}換成圖片，用的是圖層合併後的畫面。`] : []),
    ...(printed.length ? [`${listNames(printed)}是印刷用的 CMYK，已換成螢幕的顏色。`] : []),
  ];
  return { files: ready, notes, problems };
}
