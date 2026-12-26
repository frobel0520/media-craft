/** 測試用：照公開的規格組出 JPEG、TIFF 與 RAW 的檔案結構，沒有真的畫面。 */

export const text = (value: string) => [...value].map((letter) => letter.charCodeAt(0));
export const be16 = (value: number) => [value >> 8, value & 255];
export const segment = (marker: number, data: number[]) => [0xff, marker, ...be16(data.length + 2), ...data];
export const frame = (marker: number, width: number, height: number, bits = 8, parts = 3) => segment(marker, [bits, ...be16(height), ...be16(width), parts, ...Array<number>(parts * 3).fill(1)]);
/** 影像資料裡有補位的 FF 00 與重新開始的標記。 */
const PICTURE = [1, 2, 0xff, 0, 3, 0xff, 0xd3, 4, 5];
export const SCAN = segment(0xda, [1, 1, 0, 0, 63, 0]);
export const jpeg = (width: number, height: number, { extra = [] as number[], marker = 0xc0, end = [0xff, 0xd9] } = {}) => [
  0xff, 0xd8, ...extra, ...segment(0xdb, [0, 9, 9]), ...frame(marker, width, height), ...SCAN, ...PICTURE, ...end];

type Value = string | number[] | Tag[];
export type Tag = [id: number, type: 2 | 3 | 4 | 5 | 10, value: Value];
/** 照規格寫一份 TIFF；值是另一組欄位時，寫成指到那一組的位置。 */
export function tiff(main: Tag[], { big = false, magic = 42 } = {}): number[] {
  const put = (value: number, size: number) => {
    const bytes = Array.from({ length: size }, (_, at) => Math.floor(value / 256 ** at) & 255);
    return big ? bytes.reverse() : bytes;
  };
  const out = [...text(big ? 'MM' : 'II'), ...put(magic, 2), ...put(8, 4)];
  const write = (tags: Tag[]): number => {
    const at = out.length;
    out.push(...put(tags.length, 2), ...Array<number>(tags.length * 12 + 4).fill(0));
    tags.forEach(([id, type, value], index) => {
      const inner = Array.isArray(value) && Array.isArray(value[0]) ? write(value as Tag[]) : null;
      const data = typeof value === 'string' ? [...text(value), 0] : (inner === null ? value as number[] : [inner]).flatMap((each) => put(each >>> 0, type === 3 ? 2 : 4));
      const count = typeof value === 'string' ? data.length : data.length / { 2: 1, 3: 2, 4: 4, 5: 8, 10: 8 }[type];
      let place = data;
      if (data.length > 4) {
        place = put(out.length, 4);
        out.push(...data);
      }
      const entry = [...put(id, 2), ...put(type, 2), ...put(count, 4), ...place];
      entry.forEach((byte, offset) => { out[at + 2 + index * 12 + offset] = byte; });
    });
    return at;
  };
  write(main);
  return out;
}

export const SHOT: Tag[] = [
  [0x829a, 5, [1, 250]], [0x829d, 5, [28, 10]], [0x8827, 3, [400]], [0x9003, 2, '2026:12:25 14:03:22'], [0x9011, 2, '+08:00'], [0x9204, 10, [-1, 3]],
  [0x920a, 5, [50, 1]], [0xa431, 2, 'SN-123456'], [0xa430, 2, 'Somebody'], [0xa434, 2, '50mm F1.8'],
];
export const PLACE: Tag[] = [[1, 2, 'S'], [2, 5, [25, 1, 2, 1, 30, 1]], [3, 2, 'E'], [4, 5, [121, 1, 30, 1, 0, 1]]];
export const about = (orientation: number, shot: Tag[] = SHOT): Tag[] => [
  [0x100, 3, [6000]], [0x101, 3, [4000]], [0x10f, 2, 'Example'], [0x110, 2, 'Example One'], [0x112, 3, [orientation]], [0x8769, 4, shot], [0x8825, 4, PLACE],
];

/** 一個 RAW 檔：檔頭加上一張內嵌的照片。`body` 是感光元件的大小，和照片一樣大時不提醒。 */
export const rawFile = (name: string, [width, height]: [number, number], options?: { orientation?: number; lastModified?: number }) => (
  new File([Uint8Array.from([...tiff(about(options?.orientation ?? 1)), ...jpeg(320, 213), ...jpeg(width, height)])], name, { lastModified: options?.lastModified ?? 5 }));
