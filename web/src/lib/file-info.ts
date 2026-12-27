import type { InspectReport } from '../types';
import type { RawInfo } from './camera-raw';
import { formatBytes } from './format';
import type { GifInfo } from './gif-target';
import { describeTags } from './metadata-labels';
import { parseTaken, writeTaken } from './photo-date';

export interface InfoRow { label: string; value: string }

export interface FileInfo {
  rows: InfoRow[];
  /** 傳給別人之前要留意的內容，例如「拍攝地點、相機」。 */
  privacy?: string;
  /** 這裡移除得掉的方式：直接清除，或轉檔時一起移除。 */
  cleanup?: 'strip' | 'convert-image' | 'convert-video' | 'convert-raw';
}

/** 有值才列出來。 */
export const listRows = (rows: ReadonlyArray<readonly [label: string, value: string | false | null | undefined]>): InfoRow[] =>
  rows.flatMap(([label, value]) => (value ? [{ label, value }] : []));

const RATIOS = [[1, 1], [5, 4], [4, 3], [3, 2], [16, 10], [16, 9], [2, 1], [21, 9]] as const;

/** 「1920 × 1080（16:9）」；不是常見比例時只寫尺寸。 */
export function describeSize(width: number, height: number): string {
  const ratio = Math.max(width, height) / Math.min(width, height);
  const known = RATIOS.find(([long, short]) => Math.abs(ratio / (long / short) - 1) < 0.005);
  const name = known && (width >= height ? `${known[0]}:${known[1]}` : `${known[1]}:${known[0]}`);
  return `${width} × ${height}${name ? `（${name}）` : ''}`;
}

/** 最多留幾位小數，結尾的 0 不寫。 */
export const trimNumber = (value: number, digits: number) => String(Number(value.toFixed(digits)));

/** 「1:23.4」；超過一小時寫成「1:02:03」。 */
export function describeLength(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  const two = (value: number) => String(value).padStart(2, '0');
  const [hours, minutes, rest] = [Math.floor(tenths / 36_000), Math.floor(tenths / 600) % 60, (tenths % 600) / 10];
  return hours ? `${hours}:${two(minutes)}:${two(Math.floor(rest))}` : `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
}

/** 裝置的當地時間。 */
export function describeMoment(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}/${two(date.getMonth() + 1)}/${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** 可以直接貼到地圖搜尋的寫法。 */
export const describePlace = (latitude: number, longitude: number) => `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;

/** 很多相機的型號已經包含廠牌，不重複寫。 */
export function describeCamera(make: string | null | undefined, model: string | null | undefined): string {
  if (!make || !model) return make || model || '';
  return model.toLowerCase().startsWith(make.toLowerCase().split(' ')[0]!) ? model : `${make} ${model}`;
}

function describeExposure({ exposure, aperture, iso }: InspectReport['shot']): string {
  const seconds = exposure && exposure[0] / exposure[1];
  return [
    seconds && (seconds < 0.3 ? `1/${Math.round(1 / seconds)} 秒` : `${trimNumber(seconds, 1)} 秒`),
    aperture && `f/${trimNumber(aperture[0] / aperture[1], 1)}`,
    iso && `ISO ${iso}`,
  ].filter(Boolean).join(' · ');
}

function describeLens({ lens, focalLength, focalLength35mm }: InspectReport['shot']): string {
  const length = focalLength && `${trimNumber(focalLength[0] / focalLength[1], 1)} mm`;
  return [lens, length && (focalLength35mm ? `${length}（等效 ${focalLength35mm} mm）` : length)].filter(Boolean).join(' · ');
}

const CLEANUP: Partial<Record<InspectReport['format'], FileInfo['cleanup']>> = { jpeg: 'strip', png: 'strip', webp: 'strip', avif: 'convert-image', tiff: 'convert-image', psd: 'convert-image' };
const FORMAT_NAMES: Partial<Record<InspectReport['format'], string>> = { jpeg: 'JPEG', webp: 'WebP' };

export function describeImage(report: InspectReport, { gif, pages = 1 }: { gif?: GifInfo; pages?: number } = {}): FileInfo {
  const { format, width, height, shot } = report;
  const taken = parseTaken(report.dateTime);
  const pixels = width && height ? width * height : 0;
  // 向量圖與動圖不拿來印。
  const printable = pixels > 0 && format !== 'svg' && format !== 'gif' && format !== 'ico';
  const cm = (side: number) => trimNumber((side / 300) * 2.54, 1);
  return {
    rows: listRows([
      ['格式', FORMAT_NAMES[format] ?? format.toUpperCase()],
      ['尺寸', pixels > 0 && describeSize(width!, height!)],
      ['像素', printable && pixels >= 100_000 && `${trimNumber(pixels / 10_000, 0)} 萬`],
      ['dpi', printable && report.dpi !== null && String(report.dpi)],
      ['300 dpi 印出來', printable && `${cm(width!)} × ${cm(height!)} 公分`],
      ['頁數', pages > 1 && `${pages} 頁`],
      ['格數', gif && `${gif.frames} 格`],
      ['長度', gif && gif.frames > 1 && `${trimNumber(gif.durationMs / 1000, 2)} 秒`],
      ['每秒格數', gif && gif.frames > 1 && gif.durationMs > 0 && trimNumber(gif.frames / (gif.durationMs / 1000), 2)],
      ['拍攝時間', taken && writeTaken(taken, 'slash', true)],
      ['拍攝地點', shot.location && describePlace(shot.location[0] / 1e6, shot.location[1] / 1e6)],
      ['相機', describeCamera(report.cameraMake, report.cameraModel)],
      ['鏡頭', describeLens(shot)],
      ['曝光', describeExposure(shot)],
      ['編輯軟體', report.software],
    ]),
    ...(report.hasPrivacyRisk && { privacy: describeTags(report.tagsFound.filter((tag) => !['EXIF', 'eXIf', 'APP', 'APP1'].includes(tag))) || '拍攝資訊' }),
    ...(CLEANUP[format] && { cleanup: CLEANUP[format] }),
  };
}

/** 相機的 RAW：`report` 是從裡面的拍攝紀錄得到的，沒有尺寸與位置。 */
export function describeRaw(name: string, report: InspectReport, { photo, full, place }: Omit<RawInfo, 'record'>): FileInfo {
  const { rows } = describeImage({ ...report, shot: { ...report.shot, location: place } });
  const known = [place && '拍攝地點', report.dateTime && '拍攝時間', (report.cameraMake || report.cameraModel) && '相機'].filter(Boolean);
  return {
    rows: [
      ...listRows([
        ['格式', `相機 RAW（${name.replace(/^.*\./, '').toUpperCase()}）`],
        ['尺寸', full && `大約 ${full.width} × ${full.height}`],
        ['裡面的照片', photo ? `JPEG，${photo.width} × ${photo.height}` : '沒有'],
      ]),
      ...rows.filter(({ label }) => label !== '格式'),
    ],
    privacy: known.length ? `${known.join('、')}，可能還有相機的序號` : '相機寫的紀錄，可能包括序號',
    ...(photo && { cleanup: 'convert-raw' as const }),
  };
}

/** 給人看的文字，一行一項。 */
export const infoText = (name: string, rows: readonly InfoRow[]) => [name, ...rows.map(({ label, value }) => `${label}：${value}`)].join('\n');

/** 每個檔案一列；不同種類的檔案有不同的欄位，沒有的留空。 */
export function infoCsv(files: ReadonlyArray<{ name: string; rows: readonly InfoRow[] }>): string {
  const labels = [...new Set(files.flatMap(({ rows }) => rows.map(({ label }) => label)))];
  // 試算表會把這些符號開頭的內容當成公式執行；負的座標不是公式。
  const risky = (text: string) => /^[=+\-@\t\r]/.test(text) && !/^-\d+\.\d+, -?\d+\.\d+$/.test(text);
  const cell = (text: string) => `"${(risky(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
  const lines = files.map(({ name, rows }) => [name, ...labels.map((label) => rows.find((row) => row.label === label)?.value ?? '')]);
  return [['檔名', ...labels], ...lines].map((line) => line.map(cell).join(',')).join('\r\n');
}

/** 每個檔案都有的基本資訊。 */
export const basicRows = (file: File) => listRows([
  ['檔案大小', `${formatBytes(file.size)}${file.size >= 1024 ? `（${file.size.toLocaleString('en-US')} 位元組）` : ''}`],
  ['修改時間', file.lastModified > 0 && describeMoment(new Date(file.lastModified))],
]);
