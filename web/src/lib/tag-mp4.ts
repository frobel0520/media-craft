import type { SongField, TagChange } from './song-tags';
import { concat, u32be } from './tag-bytes';

/** 每個欄位在 `ilst` 裡的名稱；第一個是要寫的，其他是同樣意思或排序用的，一起清掉才不會留下舊的。 */
const ITEMS: Record<SongField, readonly string[]> = {
  title: ['©nam', 'sonm'], artist: ['©ART', 'soar'], album: ['©alb', 'soal'], albumArtist: ['aART', 'soaa'],
  track: ['trkn'], year: ['©day'], genre: ['©gen', 'gnre'],
};

interface Box {
  type: string;
  /** 整塊資料，包含開頭。 */
  bytes: Uint8Array;
  body: Uint8Array;
}

const latin = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
const box = (type: string, ...parts: Uint8Array[]) => concat([u32be(8 + parts.reduce((sum, { length }) => sum + length, 0)), latin(type), ...parts]);

/** `udta` 結尾常多 4 個 0，不到一塊的長度，會自然略過。 */
function readBoxes(bytes: Uint8Array): Box[] {
  const boxes: Box[] = [];
  const view = viewOf(bytes);
  for (let at = 0; at + 8 <= bytes.length;) {
    let [size, header] = [view.getUint32(at), 8];
    if (size === 1 && at + 16 <= bytes.length) [size, header] = [Number(view.getBigUint64(at + 8)), 16];
    // 長度 0 是到結尾為止。
    if (size === 0) size = bytes.length - at;
    if (size < header || at + size > bytes.length) throw new Error('這個檔案的結構不完整，無法修改');
    boxes.push({ type: String.fromCharCode(...bytes.subarray(at + 4, at + 8)), bytes: bytes.subarray(at, at + size), body: bytes.subarray(at + header, at + size) });
    at += size;
  }
  return boxes;
}

/** `data` 的第一個數字是內容的種類：1 是 UTF-8、13 是 JPEG、14 是 PNG、0 是數字。 */
const item = (name: string, kind: number, content: Uint8Array) => box(name, box('data', u32be(kind), u32be(0), content));

function encodeItem(field: SongField, value: string): Uint8Array {
  const name = ITEMS[field][0]!;
  if (field !== 'track') return item(name, 1, new TextEncoder().encode(value));
  const [number = 0, total = 0] = value.split('/').map(Number);
  return item(name, 0, Uint8Array.of(0, 0, number >> 8, number & 0xff, total >> 8, total & 0xff, 0, 0));
}

/** 換掉改過的項目，其他原樣保留。 */
function editList(old: Uint8Array | null, { texts, cover }: TagChange): Uint8Array {
  const changed = Object.entries(texts) as [SongField, string][];
  const dropped = new Set([...changed.flatMap(([field]) => ITEMS[field]), ...(cover !== undefined ? ['covr'] : [])]);
  return box('ilst',
    ...(old ? readBoxes(old) : []).filter(({ type }) => !dropped.has(type)).map(({ bytes }) => bytes),
    ...changed.filter(([, value]) => value).map(([field, value]) => encodeItem(field, value)),
    ...(cover ? [item('covr', cover.mimeType === 'image/png' ? 14 : 13, cover.data)] : []));
}

const isItunesList = (body: Uint8Array) => {
  const handler = readBoxes(body.subarray(4)).find(({ type }) => type === 'hdlr');
  return !handler || String.fromCharCode(...handler.body.subarray(8, 12)) === 'mdir';
};

function editMovie(moov: Uint8Array, change: TagChange): Uint8Array<ArrayBuffer> {
  const children = readBoxes(moov);
  const userData = children.find(({ type }) => type === 'udta');
  const inside = userData ? readBoxes(userData.body) : [];
  const meta = inside.find(({ type }) => type === 'meta');
  if (meta && !isItunesList(meta.body)) throw new Error('這個檔案的資訊格式比較特別，無法修改');
  const metaParts = meta ? readBoxes(meta.body.subarray(4)) : [];
  const handler = metaParts.find(({ type }) => type === 'hdlr')?.bytes ?? box('hdlr', u32be(0), u32be(0), latin('mdirappl'), new Uint8Array(9));
  const list = editList(metaParts.find(({ type }) => type === 'ilst')?.body ?? null, change);
  const others = metaParts.filter(({ type }) => !['hdlr', 'ilst', 'free'].includes(type)).map(({ bytes }) => bytes);
  const newMeta = box('meta', u32be(0), handler, list, ...others);
  return box('moov',
    ...children.filter((child) => child !== userData).map(({ bytes }) => bytes),
    box('udta', ...inside.filter((child) => child !== meta).map(({ bytes }) => bytes), newMeta));
}

/** `moov` 變長時，記在裡面的聲音位置要跟著往後移。 */
function shiftOffsets(moov: Uint8Array, from: number, shift: number): void {
  const walk = (bytes: Uint8Array) => {
    for (const { type, body } of readBoxes(bytes)) {
      if (['trak', 'mdia', 'minf', 'stbl'].includes(type)) walk(body);
      if (type !== 'stco' && type !== 'co64') continue;
      const view = viewOf(body);
      const step = type === 'stco' ? 4 : 8;
      for (let index = 0, at = 8; index < view.getUint32(4); index++, at += step) {
        const old = step === 4 ? view.getUint32(at) : Number(view.getBigUint64(at));
        if (old < from) continue;
        if (step === 4) view.setUint32(at, old + shift);
        else view.setBigUint64(at, BigInt(old + shift));
      }
    }
  };
  walk(readBoxes(moov)[0]!.body);
}

/** 只重寫 `moov`；聲音原封不動。 */
export async function writeMp4(file: Blob, change: TagChange): Promise<Blob> {
  const outer: Array<{ type: string; start: number; end: number; header: number }> = [];
  for (let at = 0; at + 8 <= file.size;) {
    const head = new DataView(await file.slice(at, at + 16).arrayBuffer());
    let [size, header] = [head.getUint32(0), 8];
    if (size === 1 && head.byteLength === 16) [size, header] = [Number(head.getBigUint64(8)), 16];
    if (size === 0) size = file.size - at;
    if (size < header) break;
    outer.push({ type: String.fromCharCode(...new Uint8Array(head.buffer, 4, 4)), start: at, end: Math.min(file.size, at + size), header });
    at += size;
  }
  const movie = outer.find(({ type }) => type === 'moov');
  if (!movie) throw new Error('這個檔案的結構不完整，無法修改');
  const moov = editMovie(new Uint8Array(await file.slice(movie.start + movie.header, movie.end).arrayBuffer()), change);
  const shift = moov.length - (movie.end - movie.start);
  for (const { type, start, end, header } of outer) {
    if (type !== 'moof') continue;
    // 分段檔的位置通常相對於自己那一段；記絕對位置的很少見，不處理。
    const pieces = readBoxes(new Uint8Array(await file.slice(start + header, end).arrayBuffer()));
    const absolute = pieces.filter((piece) => piece.type === 'traf').flatMap(({ body }) => readBoxes(body)).some((piece) => piece.type === 'tfhd' && piece.body[3]! & 1);
    if (absolute && start > movie.start) throw new Error('這個檔案的資訊格式比較特別，無法修改');
  }
  shiftOffsets(moov, movie.end, shift);
  // 分段檔結尾的索引記的是絕對位置，不留；播放器沒有它也能拖曳。
  const rest = outer.filter(({ type, start }) => start > movie.start && type !== 'mfra').map(({ start, end }) => file.slice(start, end));
  return new Blob([file.slice(0, movie.start), moov, ...rest], { type: 'audio/mp4' });
}
