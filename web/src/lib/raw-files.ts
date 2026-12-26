import { readCameraRaw, type RawPhoto } from './camera-raw';
import { errorMessage } from './error-message';
import { isRaw, listNames, RAW_MAX_BYTES } from './file-accept';

export interface OpenedRaw extends Omit<RawPhoto, 'photo' | 'clean' | 'small'> {
  source: File;
  photo: File;
  clean: File;
  small: File;
}

/** 取出相機存在 RAW 裡的 JPEG。 */
export async function openRaw(source: File): Promise<OpenedRaw> {
  if (source.size > RAW_MAX_BYTES) throw new Error(`超過 ${RAW_MAX_BYTES / 1024 / 1024} MB，太大了`);
  const found = readCameraRaw(source, new Uint8Array(await source.arrayBuffer()));
  if (!found) throw new Error('裡面找不到相機存好的照片，可能是檔案不完整，或這款相機沒有存。可以用相機附的軟體匯出 JPEG');
  const name = `${source.name.replace(/\.[^.]+$/, '') || 'photo'}.jpg`;
  const named = (blob: Blob) => new File([blob], name, { type: 'image/jpeg', lastModified: source.lastModified });
  return { ...found, source, photo: named(found.photo), clean: named(found.clean), small: named(found.small) };
}

export const RAW_FAILED = '讀不到內容，檔案可能損壞或太大';

/** 把 RAW 換成裡面的照片，之後每個圖片工具都能處理。其他檔案原樣留著，順序不變。 */
export async function openRaws(files: readonly File[], onProgress: (percent: number) => void = () => {}): Promise<{ files: File[]; notes: string[]; problems: string[] }> {
  const ready: File[] = [];
  const taken: File[] = [];
  const smaller: string[] = [];
  const problems: string[] = [];
  const total = files.filter(isRaw).length;
  for (const file of files) {
    if (!isRaw(file)) {
      ready.push(file);
      continue;
    }
    try {
      const { photo, width, height, full } = await openRaw(file);
      ready.push(photo);
      taken.push(file);
      if (full) smaller.push(`「${file.name}」裡的照片比 RAW 小，只有 ${width.toLocaleString()} × ${height.toLocaleString()}。`);
    } catch (failure) {
      problems.push(`「${file.name}」${errorMessage(failure, RAW_FAILED)}。`);
    }
    onProgress(Math.floor((100 * (taken.length + problems.length)) / total));
  }
  const notes = taken.length ? [`已取出${listNames(taken)}裡相機存好的 JPEG。`] : [];
  if (smaller.length > 3) notes.push(`有 ${smaller.length} 張比 RAW 小，因為相機只存了較小的照片。`);
  else notes.push(...smaller);
  return { files: ready, notes, problems };
}
