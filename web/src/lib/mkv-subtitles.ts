import { BlobWindow } from './blob-window';
import { moveInner, showClock } from './subtitle-file';
import type { EmbeddedCue, EmbeddedTrack, ReadOptions, VideoSubtitles } from './video-subtitles';

/** 讀 MKV 與 WebM（Matroska，RFC 9559）裡的字幕。字幕散在整個檔案裡，所以從頭走到尾，畫面與聲音直接跳過。 */

const ID = {
  segment: 0x18538067, info: 0x1549a966, tracks: 0x1654ae6b, cluster: 0x1f43b675,
  scale: 0x2ad7b1, clusterTime: 0xe7, simpleBlock: 0xa3, group: 0xa0, block: 0xa1, duration: 0x9b, additions: 0x75a1, addition: 0xa6, additional: 0xa5,
  entry: 0xae, number: 0xd7, type: 0x83, codec: 0x86, setup: 0x63a2, name: 0x536e, language: 0x22b59c, languageTag: 0x22b59d, forced: 0x55aa, described: 0x55ab,
  encodings: 0x6d80, encoding: 0x6240, compression: 0x5034, method: 0x4254, settings: 0x4255, encryption: 0x5035,
} as const;
const SUBTITLE_TYPE = 17;
const CHUNK = 4 * 1024 * 1024;
/** 一句字幕不會這麼大；損壞的檔案才會。 */
const MAX_CUE = 1024 * 1024;
const MAX_TRACKS = 64 * 1024 * 1024;

interface Element { id: number; /** 內容有多長；沒有寫明時是 Infinity。 */ length: number; /** 開頭佔幾個位元組。 */ head: number }

/** 讀一個元素的開頭；看不懂時是 null。 */
export function readElement(bytes: Uint8Array, at = 0): Element | null {
  const idLength = Math.clz32(bytes[at] ?? 0) - 23;
  if (idLength > 4) return null;
  let id = 0;
  for (let index = 0; index < idLength; index++) id = id * 256 + (bytes[at + index] ?? 0);
  const first = bytes[at + idLength];
  const sizeLength = Math.clz32(first ?? 0) - 23;
  if (first === undefined || sizeLength > 8 || at + idLength + sizeLength > bytes.length) return null;
  let length = first & (0xff >> sizeLength);
  let open = length === 0xff >> sizeLength;
  for (let index = 1; index < sizeLength; index++) {
    const byte = bytes[at + idLength + index]!;
    if (byte !== 0xff) open = false;
    length = length * 256 + byte;
  }
  return { id, length: open ? Infinity : length, head: idLength + sizeLength };
}

function children(bytes: Uint8Array): Array<{ id: number; body: Uint8Array }> {
  const found: Array<{ id: number; body: Uint8Array }> = [];
  for (let at = 0; at < bytes.length;) {
    const element = readElement(bytes, at);
    if (!element) break;
    const from = at + element.head;
    at = Math.min(bytes.length, from + element.length);
    found.push({ id: element.id, body: bytes.subarray(from, at) });
  }
  return found;
}

const uint = (bytes: Uint8Array) => bytes.reduce((sum, byte) => sum * 256 + byte, 0);
const words = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes).replace(/\0+$/, '');

type Kind = 'srt' | 'ass' | 'ssa' | 'vtt' | 'vtt-lines' | 'pictures' | 'unknown';
const KINDS: Record<string, Kind> = {
  'S_TEXT/UTF8': 'srt', 'S_TEXT/ASCII': 'srt', 'S_TEXT/ASS': 'ass', 'S_ASS': 'ass', 'S_TEXT/SSA': 'ssa', 'S_SSA': 'ssa',
  'S_TEXT/WEBVTT': 'vtt', 'D_WEBVTT/SUBTITLES': 'vtt-lines', 'D_WEBVTT/CAPTIONS': 'vtt-lines', 'D_WEBVTT/DESCRIPTIONS': 'vtt-lines',
  'S_VOBSUB': 'pictures', 'S_VOBSUB/ZLIB': 'pictures', 'S_HDMV/PGS': 'pictures', 'S_DVBSUB': 'pictures', 'S_IMAGE/BMP': 'pictures',
};

interface Track extends EmbeddedTrack {
  kind: Kind;
  /** 壓縮時省掉的開頭，讀的時候要補回來；`zlib` 是整句壓縮過。 */
  packed: Uint8Array | 'zlib' | null;
}

function readTrack(bytes: Uint8Array): [number: number, track: Track] | null {
  const parts = new Map(children(bytes).map(({ id, body }) => [id, body]));
  const codec = words(parts.get(ID.codec));
  const isText = uint(parts.get(ID.type) ?? new Uint8Array()) === SUBTITLE_TYPE || codec.startsWith('D_WEBVTT/');
  if (!isText || codec === 'D_WEBVTT/CHAPTERS' || codec === 'D_WEBVTT/METADATA') return null;
  let kind = KINDS[codec] ?? 'unknown';
  let packed: Track['packed'] = null;
  for (const { id, body } of children(parts.get(ID.encodings) ?? new Uint8Array())) {
    if (id !== ID.encoding) continue;
    const how = children(body);
    const compression = how.find((each) => each.id === ID.compression);
    const settings = children(compression?.body ?? new Uint8Array());
    const method = settings.find((each) => each.id === ID.method);
    const algorithm = method ? uint(method.body) : 0;
    if (how.some((each) => each.id === ID.encryption) || !compression || packed || (algorithm !== 0 && algorithm !== 3)) kind = kind === 'pictures' ? kind : 'unknown';
    packed = algorithm === 3 ? settings.find((each) => each.id === ID.settings)?.body.slice() ?? null : 'zlib';
  }
  const flag = (id: number) => uint(parts.get(id) ?? new Uint8Array()) === 1;
  return [uint(parts.get(ID.number) ?? new Uint8Array()), {
    kind, packed, format: kind === 'ssa' ? 'ass' : kind === 'vtt-lines' ? 'vtt' : kind as EmbeddedTrack['format'],
    // 沒有寫語言時，規格說是英文；但多半只是沒有填，不能當真。
    language: words(parts.get(ID.languageTag) ?? parts.get(ID.language)), title: words(parts.get(ID.name)).trim(),
    forced: flag(ID.forced), described: flag(ID.described), head: (parts.get(ID.setup) ?? new Uint8Array()).slice(), cues: [],
  }];
}

const inflate = async (bytes: Uint8Array<ArrayBuffer>) => (
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer()));

/** 每一種字幕放在檔案裡的方式不同，拆成文字與其他設定。 */
function readCue({ kind }: Track, startSec: number, endSec: number | null, data: Uint8Array, extra: Uint8Array | null): EmbeddedCue | null {
  if (kind === 'srt') return { startSec, endSec, text: data };
  if (kind === 'ass' || kind === 'ssa') {
    // 「順序,圖層,樣式,名稱,…,文字」，沒有時間。
    const first = data.indexOf(44);
    const second = data.indexOf(44, first + 1);
    if (first < 0 || second < 0) return null;
    const layer = words(data.subarray(first + 1, second));
    return { startSec, endSec, text: data.subarray(second + 1), order: Number(words(data.subarray(0, first))) || 0, layer: kind === 'ssa' && !/=/.test(layer) ? `Marked=${layer || 0}` : layer };
  }
  if (kind === 'vtt') {
    const [settings = '', id = ''] = words(extra ?? undefined).split('\n');
    // 一句裡面每個字的時間從這一句開始算。
    const text = moveInner(words(data), (sec) => sec + startSec, showClock);
    return { startSec, endSec, text: new TextEncoder().encode(text), id: id.trim(), settings: settings.trim() };
  }
  // 名稱、位置各一行，然後是文字。
  const [id = '', settings = '', ...lines] = words(data).split('\n');
  return { startSec, endSec, text: new TextEncoder().encode(lines.join('\n')), id: id.trim(), settings: settings.trim() };
}

export async function readMkvSubtitles(file: Blob, { onProgress, signal }: ReadOptions): Promise<VideoSubtitles> {
  const window = new BlobWindow(file, CHUNK);
  const tracks = new Map<number, Track>();
  const waiting: Array<Promise<void>> = [];
  let scale = 1e6;
  let clusterTime = 0;
  let seenTracks = false;
  let broken = false;
  let percent = -1;

  /** 一段畫面、聲音或字幕；只有字幕才把內容讀進來。 */
  async function readBlock(at: number, length: number, duration: number | null, extra: Uint8Array | null) {
    const head = await window.read(at, Math.min(length, 12));
    const numberLength = Math.clz32(head[0] ?? 0) - 23;
    let number = (head[0] ?? 0) & (0xff >> numberLength);
    for (let index = 1; index < numberLength; index++) number = number * 256 + (head[index] ?? 0);
    const track = tracks.get(number);
    if (!track || track.kind === 'pictures' || track.kind === 'unknown' || length > MAX_CUE) return;
    const time = ((head[numberLength]! << 24) >> 16) | head[numberLength + 1]!;
    const startSec = Math.max(0, ((clusterTime + time) * scale) / 1e9);
    const endSec = duration === null ? null : startSec + (duration * scale) / 1e9;
    const data = (await window.read(at, length)).slice(numberLength + 3);
    const { cues, packed } = track;
    const slot = cues.push({ startSec, endSec, text: data }) - 1;
    const keep = (text: Uint8Array) => { cues[slot] = readCue(track, startSec, endSec, text, extra) ?? { startSec, endSec, text: new Uint8Array(), order: 0, layer: '0' }; };
    if (packed === 'zlib') {
      waiting.push(inflate(data).then(keep, () => {
        broken = true;
        cues[slot] = { startSec, endSec, text: new Uint8Array(), order: 0, layer: '0' };
      }));
    } else if (packed) {
      const whole = new Uint8Array(packed.length + data.length);
      whole.set(packed);
      whole.set(data, packed.length);
      keep(whole);
    } else keep(data);
  }

  async function readGroup(from: number, to: number) {
    let block: { at: number; length: number } | null = null;
    let duration: number | null = null;
    let extra: Uint8Array | null = null;
    for (let at = from; at < to;) {
      const element = readElement(await window.read(at, 12));
      if (!element) break;
      const body = at + element.head;
      if (element.id === ID.block) block = { at: body, length: element.length };
      else if (element.id === ID.duration) duration = uint(await window.read(body, element.length));
      else if (element.id === ID.additions && element.length < MAX_CUE) {
        const first = children(await window.read(body, element.length)).find(({ id }) => id === ID.addition);
        extra = children(first?.body ?? new Uint8Array()).find(({ id }) => id === ID.additional)?.body.slice() ?? null;
      }
      at = body + element.length;
    }
    if (block) await readBlock(block.at, block.length, duration, extra);
  }

  for (let at = 0; at < file.size;) {
    signal.throwIfAborted();
    const done = Math.floor((at / file.size) * 100);
    if (done !== percent) onProgress(percent = done);
    const element = readElement(await window.read(at, 12));
    if (!element) {
      broken = true;
      break;
    }
    const { id, length } = element;
    const body = at + element.head;
    // 這兩種只是把其他內容包起來，直接走進去；長度沒有寫明也沒關係。
    if (id === ID.segment || id === ID.cluster) {
      at = body;
      continue;
    }
    if (length === Infinity || body + length > file.size) {
      broken = true;
      break;
    }
    if (id === ID.clusterTime) clusterTime = uint(await window.read(body, length));
    else if (id === ID.simpleBlock) await readBlock(body, length, null, null);
    else if (id === ID.group) await readGroup(body, body + length);
    else if (id === ID.info) scale = uint(children(await window.read(body, length)).find((each) => each.id === ID.scale)?.body ?? Uint8Array.of(0x0f, 0x42, 0x40)) || 1e6;
    else if (id === ID.tracks && length < MAX_TRACKS && !seenTracks) {
      seenTracks = true;
      for (const { id: kind, body: entry } of children(await window.read(body, length))) {
        const track = kind === ID.entry ? readTrack(entry) : null;
        if (track) tracks.set(...track);
      }
      // 沒有字幕就不必讀完整部影片。
      if (![...tracks.values()].some(({ kind }) => kind !== 'pictures' && kind !== 'unknown')) break;
    }
    at = body + length;
  }
  await Promise.all(waiting);
  const all = [...tracks.values()];
  return {
    tracks: all.filter(({ kind }) => kind !== 'pictures' && kind !== 'unknown').map(({ kind: _kind, packed: _packed, ...track }) => track),
    pictures: all.filter(({ kind }) => kind === 'pictures').length,
    unknown: all.filter(({ kind }) => kind === 'unknown').length,
    broken,
  };
}
