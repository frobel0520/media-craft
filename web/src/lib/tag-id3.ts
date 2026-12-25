import { concat, u32be } from './tag-bytes';
import type { Cover, SongField, SongTexts, TagChange } from './song-tags';

/** `body` 是檔案裡原本的內容，不解讀就能原樣寫回去。 */
interface Frame {
  id: string;
  flags: number;
  body: Uint8Array;
}

interface Id3Tag {
  version: 3 | 4;
  frames: Frame[];
  /** 標籤在檔案裡佔多少位元組。 */
  size: number;
}

/** 每個欄位在 ID3v2 裡的名稱；第一個是要寫的，其他是同樣意思或排序用的，一起清掉才不會留下舊的。 */
const FRAMES: Record<SongField, readonly string[]> = {
  title: ['TIT2', 'TSOT'], artist: ['TPE1', 'TSOP'], album: ['TALB', 'TSOA'], albumArtist: ['TPE2', 'TSO2'],
  track: ['TRCK'], year: ['TYER', 'TDRC', 'TDAT', 'TIME'], genre: ['TCON'],
};
/** ID3v2.2 的名稱只有三個字母。 */
const OLD_NAMES: Record<string, string> = {
  TT1: 'TIT1', TT2: 'TIT2', TT3: 'TIT3', TP1: 'TPE1', TP2: 'TPE2', TP3: 'TPE3', TP4: 'TPE4', TAL: 'TALB', TRK: 'TRCK', TPA: 'TPOS', TYE: 'TYER',
  TCO: 'TCON', TCM: 'TCOM', TBP: 'TBPM', TEN: 'TENC', TSS: 'TSSE', TCR: 'TCOP', TPB: 'TPUB', TLA: 'TLAN', TLE: 'TLEN', TXT: 'TEXT', TXX: 'TXXX',
  COM: 'COMM', ULT: 'USLT', PIC: 'APIC', UFI: 'UFID',
};

const latin = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const ascii = (bytes: Uint8Array) => String.fromCharCode(...bytes);
const isAscii = (text: string) => /^[\x20-\x7e]*$/.test(text);
/** 每個位元組只用 7 個位元，才不會被當成 MP3 的開頭。 */
const readSafe = (bytes: Uint8Array, at: number) => (bytes[at]! << 21) | (bytes[at + 1]! << 14) | (bytes[at + 2]! << 7) | bytes[at + 3]!;
const safe = (value: number) => Uint8Array.of((value >>> 21) & 127, (value >>> 14) & 127, (value >>> 7) & 127, value & 127);
const readU32 = (bytes: Uint8Array, at: number) => new DataView(bytes.buffer, bytes.byteOffset).getUint32(at);

/** 有些標籤在 FF 後面多塞一個 00，避免被當成 MP3 的開頭；拿掉就是原本的內容。 */
function undoUnsync(bytes: Uint8Array): Uint8Array {
  const result = new Uint8Array(bytes.length);
  let length = 0;
  for (let at = 0; at < bytes.length; at++) {
    result[length++] = bytes[at]!;
    if (bytes[at] === 0xff && bytes[at + 1] === 0) at++;
  }
  return result.subarray(0, length);
}

/** 圖片類型在 v2.2 是三個字母，之後改成 MIME。 */
function convertOldPicture(body: Uint8Array): Uint8Array {
  const mime = ascii(body.subarray(1, 4)).toUpperCase() === 'PNG' ? 'image/png' : 'image/jpeg';
  return concat([body.subarray(0, 1), latin(`${mime}\0`), body.subarray(4)]);
}

function readFrames(bytes: Uint8Array, major: number): Frame[] {
  const frames: Frame[] = [];
  const [nameLength, headerLength] = major === 2 ? [3, 6] : [4, 10];
  const isName = (at: number) => /^[A-Z][A-Z0-9]+$/.test(ascii(bytes.subarray(at, at + nameLength)));
  let at = 0;
  while (at + headerLength < bytes.length && isName(at)) {
    const name = ascii(bytes.subarray(at, at + nameLength));
    let size = major === 2 ? readU32(bytes, at + 2) & 0xffffff : major === 3 ? readU32(bytes, at + 4) : readSafe(bytes, at + 4);
    if (major === 4) {
      // 有些軟體在 v2.4 仍然寫一般的長度；照規定的長度接不到下一個時，改用一般的。
      const fits = (length: number) => at + 10 + length === bytes.length || (at + 10 + length < bytes.length && (bytes[at + 10 + length] === 0 || isName(at + 10 + length)));
      const plain = readU32(bytes, at + 4);
      if (plain !== size && !fits(size) && fits(plain)) size = plain;
    }
    const start = at + headerLength;
    if (size === 0 || start + size > bytes.length) break;
    const body = bytes.subarray(start, start + size);
    if (major === 2) {
      const id = OLD_NAMES[name];
      if (id) frames.push({ id, flags: 0, body: id === 'APIC' ? convertOldPicture(body) : body });
    } else {
      frames.push({ id: name, flags: (bytes[at + 8]! << 8) | bytes[at + 9]!, body });
    }
    at = start + size;
  }
  return frames;
}

/** 讀出一份 ID3v2；沒有時是 null。 */
export async function readId3(file: Blob): Promise<Id3Tag | null> {
  const header = new Uint8Array(await file.slice(0, 10).arrayBuffer());
  if (header.length < 10 || ascii(header.subarray(0, 3)) !== 'ID3' || header[3]! < 2 || header[3]! > 4) return null;
  const [major, flags, length] = [header[3]!, header[5]!, readSafe(header, 6)];
  const unsync = (flags & 0x80) !== 0;
  let bytes: Uint8Array = new Uint8Array(await file.slice(10, 10 + length).arrayBuffer());
  if (unsync && major < 4) bytes = undoUnsync(bytes);
  // 延伸標頭只有檢查碼與限制，改過之後就不對了，不留。
  if (major > 2 && flags & 0x40 && bytes.length >= 4) bytes = bytes.subarray(major === 3 ? 4 + readU32(bytes, 0) : readSafe(bytes, 0));
  const frames = readFrames(bytes, major);
  // v2.4 由每一格自己註明有沒有多塞 00，標頭的標示就可以拿掉。
  if (unsync && major === 4) for (const frame of frames) frame.flags |= 0x02;
  return { version: major === 4 ? 4 : 3, frames, size: 10 + length + (major === 4 && flags & 0x10 ? 10 : 0) };
}

/** v2.3 只有 UTF-16 能寫中文；純英文用最簡單的寫法，舊播放器才讀得到。 */
function encodeText(text: string, version: 3 | 4): Uint8Array {
  if (isAscii(text)) return concat([Uint8Array.of(0), latin(text)]);
  if (version === 4) return concat([Uint8Array.of(3), new TextEncoder().encode(text)]);
  const units = Uint8Array.from({ length: text.length * 2 }, (_, at) => (text.charCodeAt(at >> 1) >> (at % 2 ? 8 : 0)) & 0xff);
  return concat([Uint8Array.of(1, 0xff, 0xfe), units]);
}

const encodePicture = ({ mimeType, data }: Cover) => concat([Uint8Array.of(0), latin(`${mimeType}\0`), Uint8Array.of(3, 0), data]);

/** 組出新的 ID3v2；沒有任何資訊時是空的。 */
export function buildId3(old: Pick<Id3Tag, 'version' | 'frames'> | null, { texts, cover }: TagChange): Uint8Array<ArrayBuffer> {
  const version = old?.version ?? 3;
  const changed = Object.entries(texts) as [SongField, string][];
  const dropped = new Set(changed.flatMap(([field]) => FRAMES[field]));
  if (cover !== undefined) dropped.add('APIC');
  const frames: Frame[] = [
    ...changed.filter(([, value]) => value).map(([field, value]) => ({
      id: field === 'year' && version === 4 ? 'TDRC' : FRAMES[field][0]!, flags: 0, body: encodeText(value, version),
    })),
    ...(old?.frames ?? []).filter(({ id }) => !dropped.has(id)),
    ...(cover ? [{ id: 'APIC', flags: 0, body: encodePicture(cover) }] : []),
  ];
  if (frames.length === 0) return new Uint8Array();
  const body = concat(frames.flatMap(({ id, flags, body: content }) => [
    latin(id), version === 4 ? safe(content.length) : u32be(content.length), Uint8Array.of(flags >> 8, flags & 0xff), content,
  ]));
  return concat([latin('ID3'), Uint8Array.of(version, 0, 0), safe(body.length), body]);
}

const V1_BYTES = 128;

/** 換掉開頭的 ID3v2。結尾的 ID3v1 存不了中文，內容又會過期，改寫進 ID3v2。 */
export async function writeMp3(file: Blob, change: TagChange, known: SongTexts): Promise<Blob> {
  let start = 0;
  let first: Id3Tag | null = null;
  for (let tag = await readId3(file); tag; tag = await readId3(file.slice(start))) {
    first ??= tag;
    start += tag.size;
  }
  let end = file.size;
  const last = new Uint8Array(await file.slice(Math.max(start, end - V1_BYTES)).arrayBuffer());
  let texts = change.texts;
  let comment: Frame[] = [];
  if (last.length === V1_BYTES && ascii(last.subarray(0, 3)) === 'TAG') {
    end -= V1_BYTES;
    if (!first) {
      texts = { ...Object.fromEntries(Object.entries(known).filter(([, value]) => value)), ...texts };
      const note = ascii(last.subarray(97, last[125] === 0 ? 125 : 127)).replace(/\0.*$/s, '').trimEnd();
      if (note) comment = [{ id: 'COMM', flags: 0, body: latin(`\0XXX\0${note}`) }];
    }
  }
  return new Blob([buildId3(first ?? { version: 3, frames: comment }, { ...change, texts }), file.slice(start, end)], { type: 'audio/mpeg' });
}

const INFO_NAMES: Record<SongField, readonly string[]> = {
  title: ['INAM', 'TITL'], artist: ['IART'], album: ['IPRD'], albumArtist: [], track: ['ITRK', 'IPRT', 'TRCK'], year: ['ICRD', 'YEAR'], genre: ['IGNR', 'GENR'],
};
const u32le = (value: number) => Uint8Array.of(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24);
/** 長度是單數時補一個 0。 */
const chunk = (name: string, body: Uint8Array) => concat([latin(name), u32le(body.length), body, new Uint8Array(body.length % 2)]);

/** WAV 自己的欄位存不了中文，所以另外存一份 ID3；純英文兩邊都寫，舊軟體才看得到。 */
export async function writeWav(file: Blob, change: TagChange): Promise<Blob> {
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (ascii(header.subarray(0, 4)) !== 'RIFF' || ascii(header.subarray(8, 12)) !== 'WAVE') throw new Error('這種 WAV 檔的資訊無法修改');
  const kept: Blob[] = [];
  let info: Uint8Array[] = [];
  let tag: Id3Tag | null = null;
  const changed = Object.entries(change.texts) as [SongField, string][];
  const stale = new Set(changed.flatMap(([field]) => INFO_NAMES[field]));
  for (let at = 12; at + 8 <= file.size;) {
    const head = new Uint8Array(await file.slice(at, at + 8).arrayBuffer());
    const name = ascii(head.subarray(0, 4));
    // 邊錄邊存的檔案沒有補上正確的長度，以檔案結尾為準。
    const size = Math.min(new DataView(head.buffer).getUint32(4, true), file.size - at - 8);
    const body = file.slice(at + 8, at + 8 + size);
    at += 8 + size + (size % 2);
    if (name === 'LIST' && ascii(new Uint8Array(await body.slice(0, 4).arrayBuffer())) === 'INFO') {
      const bytes = new Uint8Array(await body.arrayBuffer());
      for (let from = 4; from + 8 <= bytes.length;) {
        const length = new DataView(bytes.buffer).getUint32(from + 4, true);
        if (!stale.has(ascii(bytes.subarray(from, from + 4)))) info.push(chunk(ascii(bytes.subarray(from, from + 4)), bytes.subarray(from + 8, from + 8 + length)));
        from += 8 + length + (length % 2);
      }
    } else if (name.toLowerCase() === 'id3 ') {
      tag ??= await readId3(body);
    } else {
      kept.push(new Blob([latin(name), u32le(size), body, new Uint8Array(size % 2)]));
    }
  }
  info = [...info, ...changed.filter(([field, value]) => value && isAscii(value) && INFO_NAMES[field][0]).map(([field, value]) => chunk(INFO_NAMES[field][0]!, latin(`${value}\0`)))];
  if (info.length > 0) kept.push(new Blob([chunk('LIST', concat([latin('INFO'), ...info]))]));
  const id3 = buildId3(tag, change);
  if (id3.length > 0) kept.push(new Blob([chunk('id3 ', id3)]));
  const total = kept.reduce((sum, { size }) => sum + size, 4);
  if (total > 0xffffffff) throw new Error('檔案太大，無法修改');
  return new Blob([latin('RIFF'), u32le(total), latin('WAVE'), ...kept], { type: 'audio/wav' });
}
