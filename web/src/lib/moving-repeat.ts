import { gifRepeats, movingKind, pngChunks, riffChunks, gifTableBytes } from './moving-image';
import { pngChunk } from './png';

const HEADER = 13;
const NOTE = [0x21, 0xff, 11, ...[...'NETSCAPE2.0'].map((letter) => letter.charCodeAt(0)), 3, 1];

export const describePlays = (plays: number): string => (plays === 0 ? '一直重播' : plays === 1 ? '只播一次' : `播 ${plays.toLocaleString('zh-TW')} 次`);

function gifWithPlays(bytes: Uint8Array<ArrayBuffer>, plays: number): Uint8Array<ArrayBuffer>[] {
  /** GIF 記的是播完之後再播幾次；只播一次就是不記。 */
  const note = plays === 1 ? [] : [...NOTE, ...(plays === 0 ? [0, 0] : [(plays - 1) & 255, (plays - 1) >> 8]), 0];
  const start = HEADER + gifTableBytes(bytes[10]!);
  const kept: Uint8Array<ArrayBuffer>[] = [];
  let from = start;
  for (const { start: at, end } of gifRepeats(bytes)) {
    kept.push(bytes.subarray(from, at));
    from = end;
  }
  // 87a 還沒有這種區塊。
  const head = bytes.slice(0, start);
  if (note.length) head[4] = '9'.charCodeAt(0);
  return [head, Uint8Array.from(note), ...kept, bytes.subarray(from)];
}

/** 只改重播次數，其他的內容一個位元都不動。`plays` 是 0 時一直重播。 */
export function withPlays(bytes: Uint8Array<ArrayBuffer>, plays: number): Uint8Array<ArrayBuffer>[] {
  const kind = movingKind(bytes);
  if (kind === 'gif') return gifWithPlays(bytes, plays);
  const copy = bytes.slice();
  const found = [...(kind === 'webp' ? riffChunks(copy, 12) : pngChunks(copy))].find(({ type }) => type === (kind === 'webp' ? 'ANIM' : 'acTL'))?.data;
  if (!found || found.length < 6) throw new Error('找不到重播次數，檔案可能損壞');
  const view = new DataView(found.buffer, found.byteOffset, found.length);
  if (kind === 'webp') view.setUint16(4, plays, true);
  else {
    view.setUint32(4, plays);
    copy.set(pngChunk('acTL', found), found.byteOffset - 8);
  }
  return [copy];
}
