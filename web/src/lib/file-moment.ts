import type { InspectReport } from '../types';
import { isRaw, RAW_MAX_BYTES } from './file-accept';

/** 檔案的時間從哪裡來：拍攝時的紀錄、檔名裡的日期，或檔案的修改時間。 */
export type MomentSource = 'taken' | 'name' | 'file';
/** 時間一律用裝置的時區；照片記的是當地時間，照原本的數字寫。 */
export interface FileMoment { date: Date; from: MomentSource }

const two = (value: number) => String(value).padStart(2, '0');

function toDate([year, month, day, hour = 0, minute = 0, second = 0]: number[]): Date | null {
  if (hour! > 23 || minute! > 59 || second! > 59) [hour, minute, second] = [0, 0, 0];
  const date = new Date(year!, month! - 1, day, hour, minute, second);
  return date.getFullYear() === year && date.getMonth() === month! - 1 && date.getDate() === day ? date : null;
}

/** EXIF 的「2026:12:25 14:03:22」；沒有設定時間的相機會寫一串 0。 */
export function momentFromExif(text: string | null): Date | null {
  const found = text?.match(/^(\d{4})[:\-/](\d\d)[:\-/](\d\d)(?:[ T](\d\d):(\d\d)(?::(\d\d))?)?/);
  return found && Number(found[1]) >= 1826 ? toDate(found.slice(1).filter((part) => part !== undefined).map(Number)) : null;
}

const NAMED = /(?<!\d)((?:19|20)\d\d)([-_.年]?)(0[1-9]|1[0-2])(?:\2|月)(0[1-9]|[12]\d|3[01])(?:日?[-_ T.]*(?:at )?([01]\d|2[0-3])[-_.:時]?([0-5]\d)(?:[-_.:分]?([0-5]\d))?)?(?=\D|\d{3}(?!\d)|$)/;
/** 1970 年起算的毫秒數，有些聊天軟體用它當檔名。 */
const EPOCH = /(?<!\d)(1[0-9]{12})(?!\d)/;

/** 手機與軟體常把時間寫進檔名，例如「IMG_20261225_140322.jpg」「螢幕截圖 2026-12-25 14.03.22.png」。 */
export function momentFromName(name: string): Date | null {
  const found = name.match(NAMED);
  if (found) return toDate([found[1], found[3], found[4], ...found.slice(5)].filter((part) => part !== undefined).map(Number));
  const epoch = name.match(EPOCH);
  return epoch ? new Date(Number(epoch[1])) : null;
}

const PHOTO = /\.(jpe?g|heic|heif|avif|png|webp|tiff?)$/i;
const MEDIA = /\.(mp4|m4v|mov|qt|3gp|webm|mkv|m4a|mts|ts)$/i;
/** 拍攝資訊通常在開頭；JPEG 一定在。 */
const HEAD_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 100 * 1024 * 1024;

async function readRecorded(file: File, inspect: (bytes: Uint8Array) => InspectReport): Promise<Date | null> {
  if (isRaw(file)) {
    const { readTaken } = await import('./shot-info');
    const read = async (blob: Blob) => momentFromExif(readTaken(new Uint8Array(await blob.arrayBuffer())));
    return await read(file.slice(0, HEAD_BYTES)) || (file.size > HEAD_BYTES && file.size <= RAW_MAX_BYTES ? read(file) : null);
  }
  if (PHOTO.test(file.name)) {
    const read = async (blob: Blob) => momentFromExif(inspect(new Uint8Array(await blob.arrayBuffer())).dateTime);
    const date = await read(file.slice(0, HEAD_BYTES));
    return date || /\.jpe?g$/i.test(file.name) || file.size <= HEAD_BYTES || file.size > MAX_IMAGE_BYTES ? date : read(file);
  }
  return MEDIA.test(file.name) ? (await import('./file-info-media')).readRecordedAt(file) : null;
}

/** 找出檔案的時間；拍攝紀錄最可信，檔案的修改時間在傳送之後常常變成下載當天。 */
export async function readMoment(file: File, inspect: (bytes: Uint8Array) => InspectReport): Promise<FileMoment> {
  const taken = await readRecorded(file, inspect).catch(() => null);
  if (taken) return { date: taken, from: 'taken' };
  const named = momentFromName(file.name);
  return named ? { date: named, from: 'name' } : { date: new Date(file.lastModified), from: 'file' };
}

export const DATE_FORMATS = [
  { id: 'plain', write: (year: number, month: string, day: string) => `${year}${month}${day}` },
  { id: 'dash', write: (year: number, month: string, day: string) => `${year}-${month}-${day}` },
  { id: 'dot', write: (year: number, month: string, day: string) => `${year}.${month}.${day}` },
  { id: 'words', write: (year: number, month: string, day: string) => `${year}年${Number(month)}月${Number(day)}日` },
  { id: 'roc', write: (year: number, month: string, day: string) => `${String(year - 1911).padStart(3, '0')}${month}${day}` },
] as const;
export type DateFormat = (typeof DATE_FORMATS)[number]['id'];

export const writeDate = (date: Date, format: DateFormat) => (
  DATE_FORMATS.find(({ id }) => id === format)!.write(date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())));
export const writeTime = (date: Date) => [date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join('');
