import { BlobWindow } from './blob-window';
import type { EmbeddedCue, EmbeddedTrack, ReadOptions, VideoSubtitles } from './video-subtitles';

/** 讀 MP4 與 MOV（ISO/IEC 14496-12、14496-30、3GPP TS 26.245）裡的字幕。目錄寫明每一句在檔案的哪裡，直接去讀。 */

const CHUNK = 64 * 1024;
const MAX_MOVIE = 512 * 1024 * 1024;

const kindAt = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** 讀一塊資料的開頭：種類、內容從哪裡開始、整塊多長。 */
function readHead(bytes: Uint8Array, left: number): { kind: string; head: number; length: number } | null {
  if (bytes.length < 8) return null;
  const data = view(bytes);
  let [length, head] = [data.getUint32(0), 8];
  if (length === 1 && bytes.length >= 16) [length, head] = [Number(data.getBigUint64(8)), 16];
  if (length === 0) length = left;
  return length >= head ? { kind: kindAt(bytes, 4), head, length } : null;
}

interface Box { kind: string; body: Uint8Array }
function boxes(bytes: Uint8Array): Box[] {
  const found: Box[] = [];
  for (let at = 0; at < bytes.length;) {
    const box = readHead(bytes.subarray(at, at + 16), bytes.length - at);
    if (!box) break;
    found.push({ kind: box.kind, body: bytes.subarray(at + box.head, at + box.length) });
    at += box.length;
  }
  return found;
}
function find(bytes: Uint8Array, ...path: string[]): Uint8Array | null {
  return path.reduce<Uint8Array | null>((inside, kind) => inside && (boxes(inside).find((box) => box.kind === kind)?.body ?? null), bytes);
}

const words = (bytes: Uint8Array | null) => new TextDecoder().decode(bytes ?? new Uint8Array()).replace(/\0.*$/s, '').trim();
/** 三個字母擠在 15 個位元裡。 */
const packedLanguage = (code: number) => (code < 0x400 || code === 0x7fff ? '' : String.fromCharCode(...[10, 5, 0].map((shift) => ((code >> shift) & 31) + 96)));
/** 軟體自己填的名稱，不是給人看的。 */
const TOOL_NAME = /handler|core media|^#|gpac|iso media|mainconcept|apple/i;

interface Sample { at: number; length: number; from: number; to: number }
/** 每一句在檔案的哪裡、什麼時候出現；時間還是這一軌自己的單位。 */
function listSamples(table: Uint8Array): Sample[] {
  const part = (kind: string) => { const body = find(table, kind); return body && body.length >= 8 ? view(body) : null; };
  const [times, chunks, sizes] = [part('stts'), part('stsc'), part('stsz')];
  const [near, far] = [part('stco'), part('co64')];
  if (!times || !chunks || !sizes || !(near ?? far)) return [];
  const count = sizes.getUint32(8);
  const same = sizes.getUint32(4);
  const chunkCount = (near ?? far)!.getUint32(4);
  const samples: Sample[] = [];
  let run = 0;
  let [timeRun, left, clock] = [0, 0, 0];
  for (let chunk = 0; chunk < chunkCount && samples.length < count; chunk++) {
    while (run + 1 < chunks.getUint32(4) && chunks.getUint32(8 + (run + 1) * 12) <= chunk + 1) run++;
    let at = near ? near.getUint32(8 + chunk * 4) : Number(far!.getBigUint64(8 + chunk * 8));
    for (let each = chunks.getUint32(8 + run * 12 + 4); each > 0 && samples.length < count; each--) {
      while (!left && timeRun < times.getUint32(4)) left = times.getUint32(8 + timeRun++ * 8);
      if (!left) return samples;
      left--;
      const lasts = times.getUint32(8 + (timeRun - 1) * 8 + 4);
      const length = same || sizes.getUint32(12 + samples.length * 4);
      samples.push({ at, length, from: clock, to: clock + lasts });
      at += length;
      clock += lasts;
    }
  }
  return samples;
}

const [BOLD, ITALIC, UNDERLINE] = [1, 2, 4];
/** 3GPP 的文字：長度、文字，後面可能有字型樣式。 */
function readTimedText(data: Uint8Array): Uint8Array {
  if (data.length < 2) return new Uint8Array();
  const length = view(data).getUint16(0);
  const text = data.subarray(2, 2 + length);
  const wide = text[0] === 0xfe && text[1] === 0xff ? 'utf-16be' : text[0] === 0xff && text[1] === 0xfe ? 'utf-16le' : null;
  const styles = find(data.subarray(2 + length), 'styl');
  const marks: Array<{ at: number; tag: string }> = [];
  if (styles && styles.length >= 2) {
    const data = view(styles);
    for (let index = 0; index < data.getUint16(0) && 2 + (index + 1) * 12 <= styles.length; index++) {
      const [from, to, face] = [data.getUint16(2 + index * 12), data.getUint16(4 + index * 12), styles[8 + index * 12]!];
      if (to <= from) continue;
      for (const [bit, name] of [[BOLD, 'b'], [ITALIC, 'i'], [UNDERLINE, 'u']] as const) {
        if (face & bit) marks.push({ at: from, tag: `<${name}>` }, { at: to, tag: `</${name}>` });
      }
    }
  }
  // 沒有樣式時照抄位元組，編碼寫錯的檔案才救得回來。
  if (!wide && !marks.length) return text.slice();
  const letters = Array.from(new TextDecoder(wide ?? 'utf-8').decode(text));
  const pieces = letters.map((letter, at) => marks.filter((mark) => mark.at === at).map(({ tag }) => tag).join('') + letter);
  return new TextEncoder().encode(pieces.join('') + marks.filter((mark) => mark.at >= letters.length).map(({ tag }) => tag).join(''));
}

type Read = (data: Uint8Array, startSec: number, endSec: number) => EmbeddedCue[];
const readText: Read = (data, startSec, endSec) => [{ startSec, endSec, text: readTimedText(data) }];
const readVtt: Read = (data, startSec, endSec) => boxes(data).flatMap(({ kind, body }) => (kind !== 'vttc' ? [] : [{
  startSec, endSec, text: (find(body, 'payl') ?? new Uint8Array()).slice(), id: words(find(body, 'iden')), settings: words(find(body, 'sttg')),
}]));

const same = (one: Uint8Array, other: Uint8Array) => one.length === other.length && one.every((byte, at) => byte === other[at]);
/** 兩句重疊時，同一句會被切成好幾段；接回來。 */
function joinCues(cues: EmbeddedCue[]): EmbeddedCue[] {
  const joined: EmbeddedCue[] = [];
  for (const cue of cues) {
    const before = joined.slice(-20).find((each) => Math.abs(each.endSec! - cue.startSec) < 0.002 && each.id === cue.id && each.settings === cue.settings && same(each.text, cue.text));
    if (before) before.endSec = cue.endSec; else joined.push(cue);
  }
  return joined;
}

export async function readMp4Subtitles(file: Blob, { onProgress, signal }: ReadOptions): Promise<VideoSubtitles> {
  const window = new BlobWindow(file, CHUNK);
  const result: VideoSubtitles = { tracks: [], pictures: 0, unknown: 0, broken: false };
  let movie: Uint8Array | null = null;
  for (let at = 0; at < file.size && !movie;) {
    signal.throwIfAborted();
    const box = readHead(await window.read(at, 16), file.size - at);
    if (!box) break;
    if (box.kind === 'moov' && box.length < MAX_MOVIE) movie = new Uint8Array(await file.slice(at + box.head, at + box.length).arrayBuffer());
    at += box.length;
  }
  if (!movie) throw new Error('影片不完整，找不到目錄');

  const entries = boxes(movie).filter(({ kind }) => kind === 'trak').map(({ body }) => body);
  const header = find(movie, 'mvhd');
  const movieScale = header ? view(header).getUint32(header[0] === 1 ? 20 : 12) : 1000;
  // 章節也是文字，但不是字幕。
  const chapters = new Set(entries.flatMap((entry) => {
    const list = find(entry, 'tref', 'chap');
    return list ? Array.from({ length: list.length >> 2 }, (_, index) => view(list).getUint32(index * 4)) : [];
  }));

  const jobs: Array<{ track: EmbeddedTrack; samples: Sample[]; toSec: (time: number) => number; read: Read }> = [];
  for (const entry of entries) {
    const media = find(entry, 'mdia');
    const [head, about, handler, table] = [find(entry, 'tkhd'), media && find(media, 'mdhd'), media && find(media, 'hdlr'), media && find(media, 'minf', 'stbl')];
    if (!media || !head || !about || !handler || !table || chapters.has(view(head).getUint32(head[0] === 1 ? 20 : 12))) continue;
    if (!/^(sbtl|subt|text|clcp|subp)$/.test(kindAt(handler, 8))) continue;
    const setup = find(table, 'stsd');
    const [description] = setup ? boxes(setup.subarray(8)) : [];
    const read = description?.kind === 'tx3g' || description?.kind === 'text' ? readText : description?.kind === 'wvtt' ? readVtt : null;
    const samples = read ? listSamples(table) : [];
    if (!description || !read || !samples.length) {
      if (description?.kind === 'mp4s') result.pictures++; else result.unknown++;
      continue;
    }
    const [scale, code] = about[0] === 1 ? [view(about).getUint32(20), view(about).getUint16(32)] : [view(about).getUint32(12), view(about).getUint16(20)];
    // 剪輯表可以讓整軌晚一點開始，或跳過開頭。
    let shift = 0;
    const edits = find(entry, 'edts', 'elst');
    if (edits) {
      const [data, long] = [view(edits), edits[0] === 1];
      for (let index = 0, at = 8; index < data.getUint32(4) && at + (long ? 20 : 12) <= edits.length; index++, at += long ? 20 : 12) {
        const from = long ? Number(data.getBigInt64(at + 8)) : data.getInt32(at + 4);
        if (from < 0) shift += (long ? Number(data.getBigUint64(at)) : data.getUint32(at)) / movieScale;
        else { shift -= from / scale; break; }
      }
    }
    const [given, name] = [words(find(entry, 'udta', 'name')), words(handler.subarray(24))];
    const track: EmbeddedTrack = {
      format: read === readVtt ? 'vtt' : 'srt', language: words(find(media, 'elng')?.subarray(4) ?? null) || packedLanguage(code),
      title: given || (TOOL_NAME.test(name) ? '' : name.replace(/^[\x00-\x1f]/, '')), forced: false, described: false,
      head: read === readVtt ? (find(description.body.subarray(8), 'vttC') ?? new Uint8Array()).slice() : new Uint8Array(), cues: [],
    };
    result.tracks.push(track);
    jobs.push({ track, samples, read, toSec: (time) => Math.max(0, time / scale + shift) });
  }

  const total = jobs.reduce((sum, { samples }) => sum + samples.length, 0);
  let done = 0;
  for (const { track, samples, toSec, read } of jobs) {
    for (const { at, length, from, to } of samples) {
      if (done++ % 50 === 0) {
        signal.throwIfAborted();
        onProgress(Math.floor((done / total) * 100));
      }
      if (at + length > file.size) result.broken = true;
      // 沒有字幕的時候放的是空的一句。
      else if (length > 2 && toSec(to) > toSec(from)) track.cues.push(...read((await window.read(at, length)).slice(), toSec(from), toSec(to)));
    }
    if (read === readVtt) track.cues = joinCues(track.cues);
  }
  return result;
}
