import type { Size } from './crop-box';

/** 一個欄位：`values` 是文字或數字；分數是分子、分母接著放。 */
interface Tag { type: number; values: string | number[] }
type Tags = ReadonlyMap<number, Tag>;

const [ASCII, SHORT, LONG, RATIONAL, UNDEFINED, SIGNED_RATIONAL] = [2, 3, 4, 5, 7, 10];
const BYTES_PER_VALUE: Record<number, number> = { [ASCII]: 1, [SHORT]: 2, [LONG]: 4, [RATIONAL]: 8, [SIGNED_RATIONAL]: 8 };
const [WIDTH, HEIGHT, MAKE, MODEL, ORIENTATION, SUB_IFDS, EXIF_IFD, DATE_TIME, TAKEN, COLOUR_SPACE, INTEROP_IFD, GPS_IFD] = [
  0x100, 0x101, 0x10f, 0x110, 0x112, 0x14a, 0x8769, 0x132, 0x9003, 0xa001, 0xa005, 0x8825];

/** 留在照片裡的說明。序號、擁有者、位置與廠牌自己的資料不在裡面，就不會被帶出去。 */
const KEPT_ABOUT = [MAKE, MODEL];
const KEPT_SHOT = [
  0x829a, // 快門
  0x829d, // 光圈
  0x8822, // 拍攝模式
  0x8827, // ISO
  TAKEN,
  0x9011, // 時區
  0x9204, // 曝光補償
  0x9209, // 閃光燈
  0x920a, // 焦距
  0xa405, // 等效焦距
  0xa434, // 鏡頭
];
const READ = new Set([...KEPT_ABOUT, ...KEPT_SHOT, WIDTH, HEIGHT, ORIENTATION, SUB_IFDS, EXIF_IFD, DATE_TIME, COLOUR_SPACE, INTEROP_IFD, GPS_IFD, 1, 2, 3, 4, 5, 6, 7, 0xa002, 0xa003]);
const LONGEST_TEXT = 256;
const MOST_VALUES = 16;
const MOST_IFDS = 8;

export interface ShotInfo {
  /** EXIF 的方向，1 到 8。 */
  orientation: number;
  /** 相機設成 Adobe RGB。 */
  wideColour: boolean;
  /** RAW 本身的大小。 */
  full: Size | null;
  make: string;
  model: string;
  /** EXIF 的寫法：「2026:12:25 14:03:22」。 */
  taken: string;
  /** 緯度與經度，單位是百萬分之一度；南緯與西經是負的。只用來提醒，不會寫進照片。 */
  place: [number, number] | null;
  kept: Tags;
}

const letters = (bytes: Uint8Array, from: number, length: number) => String.fromCharCode(...bytes.subarray(from, from + length));

/** 讀一份 TIFF 結構：RAW、相機寫的 EXIF 與 CR3 裡的說明都是這種格式。內容壞掉時讀到哪裡算哪裡。 */
class Directory {
  private readonly view: DataView;
  private readonly little: boolean;
  readonly valid: boolean;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const order = letters(bytes, 0, 2);
    this.little = order === 'II';
    this.valid = bytes.length >= 8 && (this.little || order === 'MM');
  }

  get first(): number { return this.view.getUint32(4, this.little); }
  /** Panasonic 與 Leica 的 RAW 用自己的編號。 */
  get isPanasonic(): boolean { return this.view.getUint16(2, this.little) === 0x55; }

  read(at: number): { tags: Tags; next: number } {
    const tags = new Map<number, Tag>();
    const { view, bytes, little } = this;
    if (at < 8 || at + 2 > bytes.length) return { tags, next: 0 };
    const count = view.getUint16(at, little);
    const end = at + 2 + count * 12;
    if (end > bytes.length) return { tags, next: 0 };
    for (let entry = at + 2; entry < end; entry += 12) {
      const [id, type, length] = [view.getUint16(entry, little), view.getUint16(entry + 2, little), view.getUint32(entry + 4, little)];
      const size = BYTES_PER_VALUE[type];
      if (!READ.has(id) || !size || !length || length > (type === ASCII ? LONGEST_TEXT : MOST_VALUES)) continue;
      const from = size * length <= 4 ? entry + 8 : view.getUint32(entry + 8, little);
      if (from + size * length > bytes.length) continue;
      const number = (index: number) => (type === SHORT ? view.getUint16(from + index * 2, little)
        : type === SIGNED_RATIONAL ? view.getInt32(from + index * 4, little) : view.getUint32(from + index * 4, little));
      const values = type === ASCII ? letters(bytes, from, length).replace(/\0[^]*$/, '').trim()
        : Array.from({ length: type === RATIONAL || type === SIGNED_RATIONAL ? length * 2 : length }, (_, index) => number(index));
      if (values.length) tags.set(id, { type, values });
    }
    return { tags, next: end + 4 <= bytes.length ? view.getUint32(end, little) : 0 };
  }
}

const numberIn = (tags: Tags, id: number): number => {
  const values = tags.get(id)?.values;
  return Array.isArray(values) ? values[0]! : 0;
};

/** 度、分、秒各是一個分數。 */
function readPlace(tags: Tags): [number, number] | null {
  const side = (id: number, negative: string) => {
    const parts = tags.get(id + 1)?.values;
    if (!Array.isArray(parts) || parts.length !== 6 || !parts[1]) return null;
    const degrees = [0, 1, 2].reduce((sum, at) => sum + parts[at * 2]! / (parts[at * 2 + 1] || 1) / 60 ** at, 0);
    return Math.round(degrees * 1e6) * (tags.get(id)?.values === negative ? -1 : 1);
  };
  const [latitude, longitude] = [side(1, 'S'), side(3, 'W')];
  // 沒有定位到的相機會寫一串 0。
  return latitude === null || longitude === null || (!latitude && !longitude) ? null : [latitude, longitude];
}

interface Found { full: Size | null; compatibility: string; place: [number, number] | null }

/** 主要的、曝光的與相容性的欄位依序合在一起，並找出裡面最大的畫面。先讀到的優先。 */
function readAll(bytes: Uint8Array, into: Map<number, Tag>): Found {
  const file = new Directory(bytes);
  const found: Found = { full: null, compatibility: '', place: null };
  if (!file.valid) return found;
  const consider = (width: number, height: number) => {
    if (width * height > (found.full ? found.full.width * found.full.height : 0)) found.full = { width, height };
  };
  const seen = new Set<number>();
  const waiting = [file.first];
  while (waiting.length && seen.size < MOST_IFDS) {
    const at = waiting.shift()!;
    if (seen.has(at)) continue;
    seen.add(at);
    const { tags, next } = file.read(at);
    consider(numberIn(tags, WIDTH), numberIn(tags, HEIGHT));
    if (file.isPanasonic) consider(numberIn(tags, 7) - numberIn(tags, 5), numberIn(tags, 6) - numberIn(tags, 4));
    const inner = tags.get(SUB_IFDS)?.values;
    if (Array.isArray(inner)) waiting.push(...inner);
    if (next) waiting.push(next);
    // CR3 把位置另外存成一份，不在編號 0x8825 下面。
    found.place ??= readPlace(tags.has(GPS_IFD) ? file.read(numberIn(tags, GPS_IFD)).tags : tags);
    const groups = [tags];
    if (tags.has(EXIF_IFD)) groups.push(file.read(numberIn(tags, EXIF_IFD)).tags);
    for (const group of groups) {
      consider(numberIn(group, 0xa002), numberIn(group, 0xa003));
      const index = group.has(INTEROP_IFD) && file.read(numberIn(group, INTEROP_IFD)).tags.get(1)?.values;
      if (typeof index === 'string') found.compatibility ||= index;
      for (const [id, tag] of group) if (!into.has(id)) into.set(id, tag);
    }
  }
  return found;
}

/** Canon 的 CR3 是影片那種格式，說明分成好幾份，各自是一個 TIFF：相機、曝光與位置。 */
function canonBlocks(bytes: Uint8Array): Uint8Array[] {
  if (letters(bytes, 4, 8) !== 'ftypcrx ') return [];
  const head = bytes.subarray(0, 1 << 20);
  const found: Uint8Array[] = [];
  for (let at = head.indexOf(0x43); at >= 0; at = head.indexOf(0x43, at + 1)) if (/^CMT[124]$/.test(letters(head, at, 4))) found.push(bytes.subarray(at + 4));
  return found;
}

/** `inside` 是照片自己帶的 EXIF 在哪裡；沒有的欄位再從 RAW 找。 */
export function readExif(bytes: Uint8Array, inside: readonly [number, number] | null): ShotInfo {
  const all = new Map<number, Tag>();
  const own = inside && readAll(bytes.subarray(...inside), all);
  const outer = [bytes, ...canonBlocks(bytes)].map((block) => readAll(block, all));
  const sizes = outer.flatMap(({ full }) => full ?? []);
  const text = (id: number) => {
    const values = all.get(id)?.values;
    return typeof values === 'string' ? values : '';
  };
  const orientation = numberIn(all, ORIENTATION);
  const compatibility = own?.compatibility || outer.map((each) => each.compatibility).find(Boolean);
  const when = (id: number) => (/^[12]\d{3}:/.test(text(id)) ? text(id) : '');
  return {
    orientation: orientation >= 1 && orientation <= 8 ? orientation : 1,
    // 有的廠牌直接寫 2；其他的寫「未校正」，再用 R03 註明是 Adobe RGB。
    wideColour: numberIn(all, COLOUR_SPACE) === 2 || compatibility === 'R03',
    full: sizes.sort((one, two) => two.width * two.height - one.width * one.height)[0] ?? null,
    place: own?.place ?? outer.map((each) => each.place).find(Boolean) ?? null,
    make: text(MAKE), model: text(MODEL), taken: when(TAKEN) || when(DATE_TIME),
    kept: new Map([...KEPT_ABOUT, ...KEPT_SHOT].flatMap((id) => (all.has(id) && id !== TAKEN ? [[id, all.get(id)!] as const] : []))),
  };
}

/** 只要拍攝時間；`bytes` 可以只是檔案的開頭。富士與 Sigma 的 RAW 沒有自己的紀錄，寫在裡面那張 JPEG。 */
export function readTaken(bytes: Uint8Array): string {
  const { taken } = readExif(bytes, null);
  if (taken) return taken;
  for (let at = bytes.indexOf(0x45); at >= 0; at = bytes.indexOf(0x45, at + 1)) {
    if (/^Exif\0\0(II|MM)$/.test(letters(bytes, at, 8))) return readExif(bytes, [at + 6, bytes.length]).taken;
  }
  return '';
}

/** 寫一份新的 EXIF。`keep` 是 false 時只留方向；方向是正的就不必寫，回傳 null。 */
export function exifBlock({ orientation, wideColour, taken, kept }: ShotInfo, keep: boolean): Uint8Array | null {
  if (!keep && orientation === 1) return null;
  const pick = (ids: readonly number[]) => ids.flatMap((id): Array<[number, Tag]> => (kept.has(id) ? [[id, kept.get(id)!]] : []));
  const main: Array<[number, Tag]> = [...(keep ? pick(KEPT_ABOUT) : []), [ORIENTATION, { type: SHORT, values: [orientation] }]];
  const shot: Array<[number, Tag]> = keep ? [
    ...pick(KEPT_SHOT), ...(taken ? [[TAKEN, { type: ASCII, values: taken }] as [number, Tag]] : []),
    [0x9000, { type: UNDEFINED, values: '0230' }], [COLOUR_SPACE, { type: SHORT, values: [wideColour ? 0xffff : 1] }],
  ] : [];
  if (shot.length) main.push([EXIF_IFD, { type: LONG, values: [0] }]);

  const out: number[] = [0x49, 0x49, 42, 0, 8, 0, 0, 0];
  const put = (at: number, value: number, size: number) => { for (let index = 0; index < size; index++) out[at + index] = value >> (8 * index) & 255; };
  const directory = (tags: Array<[number, Tag]>): Map<number, number> => {
    const at = out.length;
    const places = new Map<number, number>();
    out.push(...Array<number>(2 + tags.length * 12 + 4).fill(0));
    put(at, tags.length, 2);
    for (const [index, [id, { type, values }]] of tags.sort(([one], [two]) => one - two).entries()) {
      const entry = at + 2 + index * 12;
      const wide = type === SHORT ? 2 : 4;
      const data = typeof values === 'string' ? [...values, ...(type === ASCII ? ['\0'] : [])].map((letter) => letter.charCodeAt(0) & 255)
        : values.flatMap((value) => Array.from({ length: wide }, (_, byte) => value >> (8 * byte) & 255));
      put(entry, id, 2);
      put(entry + 2, type, 2);
      put(entry + 4, typeof values === 'string' ? data.length : values.length / (type === RATIONAL || type === SIGNED_RATIONAL ? 2 : 1), 4);
      places.set(id, entry + 8);
      if (data.length <= 4) data.forEach((byte, offset) => { out[entry + 8 + offset] = byte; });
      else {
        put(entry + 8, out.length, 4);
        out.push(...data);
        if (out.length % 2) out.push(0);
      }
    }
    return places;
  };
  const pointer = directory(main).get(EXIF_IFD);
  if (pointer !== undefined) {
    put(pointer, out.length, 4);
    directory(shot);
  }
  return Uint8Array.from(out);
}
