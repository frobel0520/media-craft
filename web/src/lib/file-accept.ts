type FileInfo = Pick<File, 'name' | 'type'>;

/** 用和 <input accept> 相同的規則判斷，拖放與貼上才會和選檔視窗一致。 */
export function matchesAccept(file: FileInfo, accept: string): boolean {
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return accept.toLowerCase().split(',').map((token) => token.trim()).some((token) => {
    if (token.startsWith('.')) return name.endsWith(token);
    if (token.endsWith('/*')) return type.startsWith(token.slice(0, -1));
    return token !== '' && type === token;
  });
}

/** 掃描機、傳真與修圖軟體用的格式。瀏覽器打不開，選檔時先換成一般圖片，見 `tiff-files.ts`。 */
const TIFF_ACCEPT = '.tif,.tiff,image/tiff';
export const isTiff = (file: FileInfo) => matchesAccept(file, TIFF_ACCEPT);

/** 大部分圖片工具能讀的格式。 */
export const PHOTO_ACCEPT = `.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp,${TIFF_ACCEPT}`;
export const PHOTO_FORMATS = 'JPEG、PNG、WebP、TIFF';

/** 攝影機、電視錄影與串流用的格式。瀏覽器打不開，選檔時先換成 MP4，見 `transport-stream.ts`。 */
export const STREAM_ACCEPT = 'video/mp2t,.ts,.mts,.m2ts,.m2t';
export const isStream = (file: FileInfo) => matchesAccept(file, STREAM_ACCEPT);
/** 要打開看過才知道：MKV 的聲音常是 AC-3，瀏覽器播不出來。 */
export const mayNeedMp4 = (file: FileInfo) => isStream(file) || matchesAccept(file, 'video/x-matroska,.mkv');

/** 有滑鼠或觸控板才能把檔案拖進來；手機不要叫人拖曳。 */
export const canDrag = () => window.matchMedia?.('(any-pointer: fine)').matches ?? true;

export interface PickRules {
  accepts: (file: File) => boolean;
  /** 給使用者看的格式說明，例如「JPEG、PNG、WebP」。 */
  formats: string;
  multiple: boolean;
  maxBytes?: number;
}

export function listNames(files: ReadonlyArray<Pick<File, 'name'>>): string {
  const names = files.slice(0, 3).map(({ name }) => `「${name}」`).join('、');
  return files.length > 3 ? `${names}等 ${files.length} 個檔案` : names;
}

/** 挑出能用的檔案，並說明其餘的為什麼沒加入；全部可用時 notice 是空字串。 */
export function sortFiles(files: File[], rules: PickRules): { accepted: File[]; notice: string } {
  const wrongType = files.filter((file) => !rules.accepts(file));
  const known = files.filter((file) => rules.accepts(file));
  const empty = known.filter((file) => file.size === 0);
  const maxBytes = rules.maxBytes ?? Infinity;
  const tooLarge = known.filter((file) => file.size > maxBytes);
  const usable = known.filter((file) => file.size > 0 && file.size <= maxBytes);
  const accepted = rules.multiple ? usable : usable.slice(0, 1);

  const notes: string[] = [];
  if (wrongType.length > 0) {
    notes.push(`無法加入${listNames(wrongType)}，這裡支援 ${rules.formats}。`);
    if (wrongType.some(({ name }) => /\.hei[cf]$/i.test(name))) notes.push('HEIC 照片請先轉成 JPEG。');
  }
  if (tooLarge.length > 0) notes.push(`${listNames(tooLarge)}超過 ${Math.round(maxBytes / 1024 / 1024)} MB，無法加入。`);
  if (empty.length > 0) notes.push(`${listNames(empty)}沒有內容，無法加入。`);
  if (usable.length > accepted.length) notes.push(`一次處理一個檔案，已使用${listNames(accepted)}。`);
  return { accepted, notice: notes.join('') };
}
