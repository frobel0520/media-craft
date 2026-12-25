import type { InspectReport } from '../types';

/** 相機記下的當地時間。EXIF 沒有時區，所以不換算，照原本的數字寫。 */
export interface TakenAt {
  year: number;
  month: number;
  day: number;
  /** 自己填日期的照片沒有時間。 */
  time?: string;
}

/** 讀出「2026:12:25 14:03:22」或「2026-12-25」；沒有設定時間的相機會寫一串 0，當作沒有。 */
export function parseTaken(text: string | null): TakenAt | null {
  const found = text?.match(/^(\d{4})[:\-/](\d{2})[:\-/](\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!found) return null;
  const [year, month, day] = found.slice(1, 4).map(Number);
  const real = new Date(Date.UTC(year, month - 1, day));
  if (year < 1826 || real.getUTCMonth() !== month - 1 || real.getUTCDate() !== day) return null;
  const [hour, minute] = [found[4], found[5]];
  return { year, month, day, ...(hour !== undefined && Number(hour) < 24 && Number(minute) < 60 && { time: `${hour}:${minute}` }) };
}

const two = (value: number) => String(value).padStart(2, '0');

export const DATE_STYLES = [
  { id: 'slash', write: ({ year, month, day }: TakenAt) => `${year}/${two(month)}/${two(day)}` },
  { id: 'film', write: ({ year, month, day }: TakenAt) => `'${two(year % 100)} ${month} ${day}` },
  { id: 'chinese', write: ({ year, month, day }: TakenAt) => `${year}年${month}月${day}日` },
  { id: 'roc', write: ({ year, month, day }: TakenAt) => `民國${year > 1911 ? year - 1911 : `前${1912 - year}`}年${month}月${day}日` },
  { id: 'dash', write: ({ year, month, day }: TakenAt) => `${year}-${two(month)}-${two(day)}` },
] as const;
export type DateStyle = (typeof DATE_STYLES)[number]['id'];

export function writeTaken(taken: TakenAt, style: DateStyle, withTime: boolean): string {
  const date = DATE_STYLES.find(({ id }) => id === style)!.write(taken);
  return withTime && taken.time ? `${date} ${taken.time}` : date;
}

/** 依序讀出每張照片的拍攝時間；沒有紀錄或讀不出來時是 null。 */
export async function readTaken(files: readonly File[], inspect: (bytes: Uint8Array) => InspectReport, signal: AbortSignal): Promise<Map<File, TakenAt | null>> {
  const found = new Map<File, TakenAt | null>();
  for (const file of files) {
    signal.throwIfAborted();
    let taken: TakenAt | null = null;
    try {
      taken = parseTaken(inspect(new Uint8Array(await file.arrayBuffer())).dateTime);
    } catch {
      // 讀不出來的照片和沒有紀錄的一樣，由使用者填日期。
    }
    found.set(file, taken);
  }
  return found;
}
