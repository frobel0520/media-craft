import type { Cover, SongField, TagChange } from './song-tags';
import { concat, u32be } from './tag-bytes';

/** 每個欄位的名稱；第一個是要寫的，其他是同樣意思或排序用的，一起清掉才不會留下舊的。 */
const COMMENTS: Record<SongField, readonly string[]> = {
  title: ['TITLE', 'TITLESORT'], artist: ['ARTIST', 'ARTISTSORT'], album: ['ALBUM', 'ALBUMSORT'], albumArtist: ['ALBUMARTIST', 'ALBUM ARTIST', 'ALBUMARTISTSORT'],
  track: ['TRACKNUMBER', 'TRACKTOTAL', 'TOTALTRACKS'], year: ['DATE', 'YEAR'], genre: ['GENRE'],
};
const PICTURES = ['METADATA_BLOCK_PICTURE', 'COVERART', 'COVERARTMIME'];

const encoder = new TextEncoder();
const u32le = (value: number) => Uint8Array.of(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24);
const sized = (bytes: Uint8Array) => concat([u32le(bytes.length), bytes]);
const ascii = (bytes: Uint8Array) => String.fromCharCode(...bytes);

function pictureBlock({ mimeType, data, width, height }: Cover): Uint8Array {
  // 3 是正面封面；24 是色彩深度，0 是沒有色盤。
  return concat([u32be(3), u32be(mimeType.length), encoder.encode(mimeType), u32be(0), u32be(width), u32be(height), u32be(24), u32be(0), u32be(data.length), data]);
}

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += ascii(bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/** 換掉改過的那幾行；沒改的不解讀，原樣寫回去。 */
export function editComments(bytes: Uint8Array, { texts, cover }: TagChange, holdsPicture: boolean): Uint8Array<ArrayBuffer> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let at = 0;
  const next = () => {
    const length = view.getUint32(at, true);
    if (at + 4 + length > bytes.length) throw new Error('歌曲資訊已損壞，無法修改');
    const part = bytes.subarray(at + 4, at + 4 + length);
    at += 4 + length;
    return part;
  };
  const vendor = next();
  const count = view.getUint32(at, true);
  at += 4;
  const changed = Object.entries(texts) as [SongField, string][];
  const dropped = new Set([...changed.flatMap(([field]) => COMMENTS[field]), ...(holdsPicture && cover !== undefined ? PICTURES : [])]);
  const lines: Uint8Array[] = [];
  for (let index = 0; index < count; index++) {
    const line = next();
    const equals = line.indexOf(0x3d);
    if (!dropped.has(ascii(line.subarray(0, Math.max(0, equals))).toUpperCase())) lines.push(line);
  }
  for (const [field, value] of changed) {
    if (!value) continue;
    const [first, total] = field === 'track' ? value.split('/') : [value];
    lines.push(encoder.encode(`${COMMENTS[field][0]}=${first}`));
    if (total) lines.push(encoder.encode(`TRACKTOTAL=${total}`));
  }
  if (holdsPicture && cover) lines.push(encoder.encode(`METADATA_BLOCK_PICTURE=${toBase64(pictureBlock(cover))}`));
  return concat([sized(vendor), u32le(lines.length), ...lines.map(sized)]);
}

const FLAC_PADDING = 1;
const FLAC_COMMENTS = 4;
const FLAC_PICTURE = 6;

/** 換掉 FLAC 開頭的資訊區塊；後面的聲音直接沿用。 */
export async function writeFlac(file: Blob, change: TagChange): Promise<Blob> {
  const read = async (from: number, length: number) => new Uint8Array(await file.slice(from, from + length).arrayBuffer());
  let at = 0;
  // 有些軟體在前面多加一份 ID3，不合規格又會過期，不留。
  for (let head = await read(at, 10); ascii(head.subarray(0, 3)) === 'ID3'; head = await read(at, 10)) {
    at += 10 + ((head[6]! << 21) | (head[7]! << 14) | (head[8]! << 7) | head[9]!);
  }
  if (ascii(await read(at, 4)) !== 'fLaC') throw new Error('這種 FLAC 檔的資訊無法修改');
  at += 4;
  const blocks: Array<{ type: number; body: Blob | Uint8Array<ArrayBuffer> }> = [];
  let comments: Uint8Array = concat([sized(encoder.encode('media-craft')), u32le(0)]);
  for (let last = false; !last;) {
    const head = await read(at, 4);
    if (head.length < 4) throw new Error('歌曲資訊已損壞，無法修改');
    last = (head[0]! & 0x80) !== 0;
    const [type, size] = [head[0]! & 0x7f, (head[1]! << 16) | (head[2]! << 8) | head[3]!];
    if (type === FLAC_COMMENTS) comments = await read(at + 4, size);
    else if (type !== FLAC_PADDING && !(type === FLAC_PICTURE && change.cover !== undefined)) blocks.push({ type, body: file.slice(at + 4, at + 4 + size) });
    at += 4 + size;
  }
  blocks.splice(1, 0, { type: FLAC_COMMENTS, body: editComments(comments, change, false) });
  if (change.cover) blocks.push({ type: FLAC_PICTURE, body: pictureBlock(change.cover) as Uint8Array<ArrayBuffer> });
  const parts = blocks.flatMap(({ type, body }, index): BlobPart[] => {
    const size = body instanceof Blob ? body.size : body.length;
    if (size > 0xffffff) throw new Error('封面太大，請換小一點的圖片');
    return [Uint8Array.of(type | (index === blocks.length - 1 ? 0x80 : 0), size >>> 16, (size >>> 8) & 0xff, size & 0xff), body];
  });
  return new Blob([encoder.encode('fLaC'), ...parts, file.slice(at)], { type: 'audio/flac' });
}

const OGG_CRC = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index << 24;
  for (let bit = 0; bit < 8; bit++) value = value & 0x80000000 ? (value << 1) ^ 0x04c11db7 : value << 1;
  return value >>> 0;
});

/** 頁面改過之後要重算檢查碼，否則播放器會跳過。 */
function sealPage(page: Uint8Array): void {
  page.fill(0, 22, 26);
  let crc = 0;
  for (let at = 0; at < page.length; at++) crc = (crc << 8) ^ OGG_CRC[((crc >>> 24) ^ page[at]!) & 0xff]!;
  page.set(u32le(crc >>> 0), 22);
}

interface OggPage {
  start: number;
  end: number;
  serial: number;
  number: number;
  /** 每一小段的長度；短於 255 就是一個封包的結尾。 */
  lacing: Uint8Array;
  body: Uint8Array;
}

function* oggPages(bytes: Uint8Array): Generator<OggPage> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  for (let at = 0; at + 27 <= bytes.length;) {
    if (ascii(bytes.subarray(at, at + 4)) !== 'OggS') throw new Error('這個 OGG 檔已損壞，無法修改');
    const lacing = bytes.subarray(at + 27, at + 27 + bytes[at + 26]!);
    const body = at + 27 + lacing.length;
    const end = Math.min(bytes.length, body + lacing.reduce((sum, length) => sum + length, 0));
    yield { start: at, end, serial: view.getUint32(at + 14, true), number: view.getUint32(at + 18, true), lacing, body: bytes.subarray(body, end) };
    at = end;
  }
}

const PAGE_SEGMENTS = 255;

/** 把封包排進一頁一頁；一頁最多 255 小段，放不下就接到下一頁。 */
function buildOggPages(packets: readonly Uint8Array[], serial: number, firstNumber: number): Uint8Array[] {
  const segments = packets.flatMap((packet) => Array.from({ length: Math.floor(packet.length / 255) + 1 }, (_, index) => packet.subarray(index * 255, index * 255 + 255)));
  const pages: Uint8Array[] = [];
  for (let at = 0; at < segments.length; at += PAGE_SEGMENTS) {
    const part = segments.slice(at, at + PAGE_SEGMENTS);
    const continued = at > 0 && segments[at - 1]!.length === 255;
    // 時間是 0；這一頁沒有任何封包結束時，規格要求全部填 1。
    const position = new Uint8Array(8).fill(part.some(({ length }) => length < 255) ? 0 : 0xff);
    const page = concat([
      encoder.encode('OggS'), Uint8Array.of(0, continued ? 1 : 0), position, u32le(serial), u32le(firstNumber + pages.length), new Uint8Array(4),
      Uint8Array.of(part.length), Uint8Array.from(part, ({ length }) => length), ...part,
    ]);
    sealPage(page);
    pages.push(page);
  }
  return pages;
}

/** 換掉第二個封包裡的資訊。頁數變了的話，後面每一頁都要重新編號。 */
export async function writeOgg(file: Blob, change: TagChange): Promise<Blob> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const packets: Uint8Array[] = [];
  let pending: Uint8Array[] = [];
  let wanted = 0;
  let prefix = 0;
  let serial = 0;
  let firstEnd = 0;
  let headerEnd = 0;
  let oldPages = 0;
  for (const page of oggPages(bytes)) {
    if (wanted === 0) {
      const head = ascii(page.body.subarray(0, 8));
      [wanted, prefix] = head === 'OpusHead' ? [2, 8] : head.startsWith('\x01vorbis') ? [3, 7] : [0, 0];
      if (wanted === 0) throw new Error('這種 OGG 檔的資訊無法修改');
      ({ serial, end: firstEnd } = page);
    } else {
      // 還有影像或別的內容交錯在一起，不處理。
      if (page.serial !== serial) throw new Error('這種 OGG 檔的資訊無法修改');
      oldPages++;
    }
    let at = 0;
    for (const length of page.lacing) {
      pending.push(page.body.subarray(at, at + length));
      at += length;
      if (length < 255) {
        packets.push(concat(pending));
        pending = [];
      }
    }
    headerEnd = page.end;
    if (packets.length >= wanted) break;
  }
  // 規格要求聲音從新的一頁開始，不是的話就不能只換前面。
  if (packets.length !== wanted || pending.length > 0) throw new Error('這種 OGG 檔的資訊無法修改');
  const old = packets[1]!;
  const comments = concat([old.subarray(0, prefix), editComments(old.subarray(prefix), change, true), Uint8Array.of(...(wanted === 3 ? [1] : []))]);
  const pages = buildOggPages([comments, ...packets.slice(2)], serial, 1);
  const shift = pages.length - oldPages;
  const rest = bytes.subarray(headerEnd);
  if (shift !== 0) {
    for (const page of oggPages(rest)) {
      if (page.serial !== serial) continue;
      const whole = rest.subarray(page.start, page.end);
      whole.set(u32le(page.number + shift), 18);
      sealPage(whole);
    }
  }
  return new Blob([bytes.subarray(0, firstEnd), ...pages as Uint8Array<ArrayBuffer>[], rest], { type: 'audio/ogg' });
}
