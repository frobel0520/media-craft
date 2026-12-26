import type { InspectReport } from '../types';
import { momentFromExif, momentFromName } from './file-moment';
import type { PhotoNotes } from './wasm-client';

/** 新的日期從哪裡來：自己填、整批提前或延後、檔名，或檔案的修改日期。 */
export type MomentWay = 'typed' | 'shift' | 'name' | 'file';

export interface PhotoFile {
  file: File;
  format: InspectReport['format'];
  /** 照片裡記錄的拍攝時間。 */
  taken: Date | null;
  width: number | null;
  height: number | null;
  dpi: number | null;
}

/** HEIC 與 AVIF 只能改原本就有的欄位。 */
const EDITABLE: ReadonlyArray<InspectReport['format']> = ['jpeg', 'png', 'webp', 'tiff', 'heic', 'avif'];
export const PHOTO_NOTES_MAX_BYTES = 100 * 1024 * 1024;
const HEAD_BYTES = 1024 * 1024;

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

/** 讀出目前的日期、尺寸與 dpi。 */
export async function readPhoto(file: File, inspect: (bytes: Uint8Array) => InspectReport): Promise<PhotoFile> {
  if (file.size > PHOTO_NOTES_MAX_BYTES) throw new Error('超過 100 MB');
  let report = inspect(await bytesOf(file.slice(0, HEAD_BYTES)));
  if (!EDITABLE.includes(report.format)) throw new Error('不能修改這種格式');
  // JPEG 的紀錄都在開頭，其他格式可能放在最後面。
  if (file.size > HEAD_BYTES && (report.format !== 'jpeg' || !report.width)) report = inspect(await bytesOf(file));
  const { format, width, height, dpi } = report;
  return { file, format, taken: momentFromExif(report.dateTime), width, height, dpi };
}

/** HEIC 與 AVIF 要改的欄位不存在時沒有地方可以寫。 */
export const isLocked = ({ format, taken, dpi }: PhotoFile, what: 'date' | 'dpi') => (
  (format === 'heic' || format === 'avif') && (what === 'date' ? !taken : dpi === null));

const two = (value: number) => String(value).padStart(2, '0');

/** 日期欄位的寫法，例如「2026-12-25T14:03:22」。 */
export const toField = (date: Date) => (
  `${String(date.getFullYear()).padStart(4, '0')}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${[date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(':')}`);

/** 沒有填完時瀏覽器給空字串；秒數是 0 時有的瀏覽器會省略。 */
export const fromField = (text: string): Date | null => (/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(text) ? momentFromExif(text) : null);

/** 照牆上時鐘的時間加減，跨月與跨年會自己進位。 */
export function shiftMoment(date: Date, minutes: number): Date {
  const days = Math.trunc(minutes / 1440);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, date.getHours(), date.getMinutes() + (minutes - days * 1440), date.getSeconds());
}

const inRange = (date: Date | null) => (date && date.getFullYear() >= 1826 && date.getFullYear() <= 9999 ? date : null);

export interface MomentPlan {
  way: MomentWay;
  typed: Date | null;
  /** 依清單順序，每張比前一張晚一秒；時間都一樣時相簿不知道誰先誰後。 */
  spread: boolean;
  /** 分鐘；負的是提前。 */
  shift: number;
}

/** 每張照片的新日期；不改或不知道時是 null。`own` 是個別填的日期。 */
export function planMoments(photos: ReadonlyArray<PhotoFile & { id: number }>, { way, typed, spread, shift }: MomentPlan, own: ReadonlyMap<number, Date | null>): Array<Date | null> {
  return photos.map(({ id, file, taken }, index) => {
    if (way === 'typed') return own.has(id) ? own.get(id)! : typed && inRange(new Date(typed.getTime() + (spread ? index * 1000 : 0)));
    if (way === 'shift') return taken && shift ? inRange(shiftMoment(taken, shift)) : null;
    return inRange(way === 'name' ? momentFromName(file.name) : new Date(file.lastModified));
  });
}

/** 打開工具時先選的做法：檔名有日期而照片沒有紀錄時，用檔名最省事。 */
export const suggestWay = (photos: readonly PhotoFile[]): MomentWay => (
  photos.length > 0 && photos.every(({ file, taken }) => !taken && momentFromName(file.name)) ? 'name' : 'typed');

/** 印出來的大小，單位是公分。 */
export const printedSize = (pixels: number, dpi: number) => Number(((pixels / dpi) * 2.54).toFixed(1));

/** 改好的照片。只有紀錄不同，其餘沿用原檔，很多張大照片也不會占滿記憶體。 */
export async function editPhotoFile(file: File, notes: PhotoNotes, edit: (bytes: Uint8Array, notes: PhotoNotes) => Uint8Array): Promise<File> {
  const before = await bytesOf(file);
  const after = edit(before, notes);
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start++;
  let end = 0;
  while (end < shorter - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  const parts = [file.slice(0, start), after.slice(start, after.length - end), file.slice(before.length - end)];
  return new File(parts, file.name, { type: file.type, lastModified: notes.moment?.getTime() ?? file.lastModified });
}

