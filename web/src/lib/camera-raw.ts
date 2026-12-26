import type { Size } from './crop-box';
import { joinBytes, u16 } from './png';
import { exifBlock, readExif, type ShotInfo } from './shot-info';

interface Segment { marker: number; start: number; end: number }
interface EmbeddedJpeg extends Size {
  start: number;
  end: number;
  /** 影像資料之前的每一段，`end` 之後接著下一段。 */
  segments: Segment[];
  /** 最後少了結束標記，要補上。 */
  open: boolean;
}

const EOI = 0xd9;
const [LAST_SIZE_MARKER, HUFFMAN, RESERVED, ARITHMETIC] = [0xcf, 0xc4, 0xc8, 0xcc];
const isRestart = (marker: number) => marker >= 0xd0 && marker <= 0xd7;

/** 有些相機把照片放在檔案最後，而且沒有寫結束標記。檔頭要記著一樣的長度，才不是檔案下載到一半。 */
function saysLength(bytes: Uint8Array, length: number): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 1 << 20));
  for (let at = 0; at + 4 <= view.byteLength; at += 2) if (view.getUint32(at) === length || view.getUint32(at, true) === length) return true;
  return false;
}

/** 從 `start` 開始是不是一張完整、瀏覽器打得開的彩色 JPEG。RAW 本身常用不失真的 JPEG 存，那種打不開，不算。 */
function jpegAt(bytes: Uint8Array, start: number): EmbeddedJpeg | null {
  const segments: Segment[] = [];
  let size: Size | null = null;
  let scanning = false;
  let at = start + 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker === EOI) break;
    if (marker < 0xc0 || (marker >= 0xd0 && marker < 0xda)) return null;
    const end = at + 2 + (bytes[at + 2]! << 8 | bytes[at + 3]!);
    if (end < at + 4 || end > bytes.length) return null;
    if (marker <= LAST_SIZE_MARKER && marker !== HUFFMAN && marker !== RESERVED && marker !== ARITHMETIC) {
      if (marker > 0xc2 || bytes[at + 4] !== 8 || bytes[at + 9] !== 3) return null;
      size = { height: bytes[at + 5]! << 8 | bytes[at + 6]!, width: bytes[at + 7]! << 8 | bytes[at + 8]! };
      if (!size.width || !size.height) return null;
    }
    if (!scanning) segments.push({ marker, start: at, end });
    at = end;
    if (marker !== 0xda) continue;
    if (!size) return null;
    scanning = true;
    for (;;) {
      at = bytes.indexOf(0xff, at);
      if (at < 0 || at + 1 >= bytes.length) return saysLength(bytes, bytes.length - start) ? { ...size, start, end: bytes.length, segments, open: true } : null;
      const next = bytes[at + 1]!;
      if (next !== 0 && next !== 0xff && !isRestart(next)) break;
      at += next === 0xff ? 1 : 2;
    }
  }
  return size && scanning && bytes[at + 1] === EOI ? { ...size, start, end: at + 2, segments, open: false } : null;
}

/** 檔案裡每一張完整的 JPEG；JPEG 裡面的縮圖不算。整個檔案找一遍只要幾毫秒，不必認識每個廠牌的格式。 */
export function embeddedJpegs(bytes: Uint8Array): EmbeddedJpeg[] {
  const found: EmbeddedJpeg[] = [];
  let at = 0;
  // 開頭是 FF D8 FF。過曝的 RAW 整片都是 FF，所以找中間的 D8。
  while ((at = bytes.indexOf(0xd8, at)) >= 0) {
    const jpeg = bytes[at - 1] === 0xff && bytes[at + 1] === 0xff ? jpegAt(bytes, at - 1) : null;
    if (jpeg) found.push(jpeg);
    at = jpeg ? jpeg.end : at + 1;
  }
  // 有損的 DNG 把 RAW 切成一塊一塊的 JPEG，不是照片。
  const alike = (one: EmbeddedJpeg) => found.filter(({ width, height }) => width === one.width && height === one.height).length;
  return found.filter((jpeg) => alike(jpeg) < 4);
}

/**
 * 和 Adobe RGB 相容的色彩描述檔。相機設成 Adobe RGB 時，裡面的 JPEG 沒有附描述檔，
 * 瀏覽器會當成一般的 sRGB，顏色變淡。數字是公開的規格。
 */
function wideColourProfile(): Uint8Array {
  const s15 = (value: number) => {
    const fixed = Math.round(value * 65_536);
    return [fixed >> 24 & 255, fixed >> 16 & 255, fixed >> 8 & 255, fixed & 255];
  };
  const u32 = (value: number) => [value >>> 24, value >>> 16 & 255, value >>> 8 & 255, value & 255];
  const text = (value: string) => [...value].map((letter) => letter.charCodeAt(0));
  const xyz = (...values: number[]) => [...text('XYZ '), 0, 0, 0, 0, ...values.flatMap(s15)];
  const name = 'Compatible with Adobe RGB (1998)';
  const curve = [...text('curv'), 0, 0, 0, 0, ...u32(1), 0x02, 0x33, 0, 0];
  const description = [...text('desc'), 0, 0, 0, 0, ...u32(name.length + 1), ...text(name), 0, ...Array<number>(4 + 4 + 2 + 1 + 67).fill(0)];
  while (description.length % 4) description.push(0);
  const tags: Array<[string, number[]]> = [
    ['desc', description],
    ['cprt', [...text('text'), 0, 0, 0, 0, ...text('Public Domain'), 0, 0, 0]],
    ['wtpt', xyz(0.9505, 1, 1.0891)],
    ['rXYZ', xyz(0.60974, 0.31111, 0.01947)],
    ['gXYZ', xyz(0.20528, 0.62567, 0.06087)],
    ['bXYZ', xyz(0.14919, 0.06322, 0.74457)],
    ['rTRC', curve], ['gTRC', curve], ['bTRC', curve],
  ];
  const directory: number[] = [];
  const data: number[] = [];
  const base = 128 + 4 + tags.length * 12;
  const places = new Map<number[], number>();
  for (const [tag, value] of tags) {
    // 三條曲線一樣，共用同一份。
    if (!places.has(value)) {
      places.set(value, base + data.length);
      data.push(...value);
    }
    directory.push(...text(tag), ...u32(places.get(value)!), ...u32(value.length));
  }
  const header = [
    ...u32(base + data.length), 0, 0, 0, 0, 2, 0x10, 0, 0, ...text('mntrRGB XYZ '), 7, 0xea, 0, 12, 0, 26, 0, 0, 0, 0, 0, 0, ...text('acsp'),
    ...Array<number>(28).fill(0), ...s15(0.9642), ...s15(1), ...s15(0.8249), ...Array<number>(48).fill(0),
  ];
  return Uint8Array.from([...header, ...u32(tags.length), ...directory, ...data]);
}

const letters = (bytes: Uint8Array, from: number, length: number) => String.fromCharCode(...bytes.subarray(from, from + length));
const isProfile = (bytes: Uint8Array, { marker, start }: Segment) => marker === 0xe2 && letters(bytes, start + 4, 11) === 'ICC_PROFILE';
const segment = (marker: number, ...parts: ArrayLike<number>[]) => (
  joinBytes([[0xff, marker], u16(parts.reduce((sum, part) => sum + part.length, 2)), ...parts]));

function exifSegment(info: ShotInfo, keepInfo: boolean): Uint8Array<ArrayBuffer> {
  const exif = exifBlock(info, keepInfo);
  return exif ? segment(0xe1, [...'Exif'].map((letter) => letter.charCodeAt(0)), [0, 0], exif) : new Uint8Array(0);
}

/** 取出其中一張：影像資料原封不動，只重寫前面的說明，所以畫質不變，也不必把整張放進記憶體。 */
function takeOut(file: Blob, bytes: Uint8Array, { start, end, segments, open }: EmbeddedJpeg, info: ShotInfo, keepInfo: boolean): Blob {
  const head: Uint8Array[] = [Uint8Array.of(0xff, 0xd8), exifSegment(info, keepInfo)];
  if (info.wideColour && !segments.some((each) => isProfile(bytes, each))) {
    head.push(segment(0xe2, [...'ICC_PROFILE'].map((letter) => letter.charCodeAt(0)), [0, 1, 1], wideColourProfile()));
  }
  for (const each of segments) {
    // 0xE0 到 0xEF 與註解是附加資訊，只留下看圖要用的描述檔與 Adobe 的色彩標記。
    const extra = (each.marker >= 0xe0 && each.marker <= 0xef) || each.marker === 0xfe;
    if (!extra || each.marker === 0xee || isProfile(bytes, each)) head.push(bytes.subarray(each.start, each.end));
  }
  // 前面要接成一塊：Firefox 只看第一塊來判斷格式，太短就說打不開。
  const parts: BlobPart[] = [joinBytes(head), file.slice(start + (segments.at(-1)!.end - start), end)];
  if (open) parts.push(Uint8Array.of(0xff, EOI));
  return new Blob(parts, { type: 'image/jpeg' });
}

export interface RawPhoto extends Size {
  /** 照片，已經標好方向，也留著日期、相機與曝光。位置與序號不留。 */
  photo: Blob;
  /** 同一張照片，只留下方向。 */
  clean: Blob;
  /** 小張的，給清單顯示用。 */
  small: Blob;
  /** 照片比 RAW 小很多時，RAW 本身的大小。包含照片用不到的邊緣，所以只是大約。 */
  full: Size | null;
}

/** 富士的檔頭寫著感光元件的大小，方式和其他廠牌不同。 */
function fujiSize(bytes: Uint8Array): Size | null {
  if (letters(bytes, 0, 15) !== 'FUJIFILMCCD-RAW') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let at = view.getUint32(92);
  if (at + 4 > bytes.length) return null;
  let left = view.getUint32(at);
  for (at += 4; left > 0 && at + 8 <= bytes.length; left--, at += 4 + view.getUint16(at + 2)) {
    if (view.getUint16(at) === 0x100) return { height: view.getUint16(at + 4), width: view.getUint16(at + 6) };
  }
  return null;
}

/** 比這還小的只是縮圖，不算照片。 */
const SHORTEST_LONG_SIDE = 600;
/** RAW 的邊緣有一圈照片用不到的像素，差一點不算比較小。 */
const MUCH_LARGER = 1.5;

const area = ({ width, height }: Size) => width * height;

/** 檔案裡有哪些照片（大的在前）與拍攝時的紀錄。沒有照片的 RAW，紀錄還是讀得到。 */
function survey(bytes: Uint8Array) {
  const jpegs = embeddedJpegs(bytes).sort((one, two) => area(two) - area(one));
  const inside = jpegs[0]?.segments.find(({ marker, start }) => marker === 0xe1 && letters(bytes, start + 4, 4) === 'Exif');
  const info = readExif(bytes, inside ? [inside.start + 10, inside.end] : null);
  const turned = info.orientation >= 5;
  const upright = ({ width, height }: Size): Size => (turned ? { width: height, height: width } : { width, height });
  const best = jpegs[0] && Math.max(jpegs[0].width, jpegs[0].height) >= SHORTEST_LONG_SIDE ? jpegs[0] : null;
  const full = fujiSize(bytes) ?? info.full;
  return { jpegs, best, info, photo: best && upright(best), full: full && area(full) > (best ? area(best) * MUCH_LARGER : 0) ? upright(full) : null };
}

/** 找出 RAW 裡相機已經處理好、最大的那張照片。沒有時是 null。 */
export function readCameraRaw(file: Blob, bytes: Uint8Array<ArrayBuffer>): RawPhoto | null {
  const { jpegs, best, info, photo, full } = survey(bytes);
  if (!best || !photo) return null;
  const small = jpegs.filter(({ width, height }) => Math.max(width, height) >= 300).at(-1)!;
  return {
    ...photo, full,
    photo: takeOut(file, bytes, best, info, true),
    clean: takeOut(file, bytes, best, info, false),
    small: takeOut(file, bytes, small, info, false),
  };
}

export interface RawInfo {
  /** 裡面那張照片的大小；沒有照片時是 null。 */
  photo: Size | null;
  full: Size | null;
  place: ShotInfo['place'];
  /** 只有拍攝紀錄、沒有畫面的 JPEG，讓看資訊的地方用一樣的方式讀。 */
  record: Uint8Array;
}

export function readRawInfo(bytes: Uint8Array): RawInfo {
  const { info, photo, full } = survey(bytes);
  return { photo, full, place: info.place, record: Uint8Array.from([0xff, 0xd8, ...exifSegment(info, true), 0xff, EOI]) };
}
