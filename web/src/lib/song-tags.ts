import { ADTS, BlobSource, FLAC, Input, MP3, MP4, OGG, QTFF, WAVE, type InputFormat } from 'mediabunny';
import { writeFlac, writeOgg } from './tag-vorbis';
import { writeMp3, writeWav } from './tag-id3';
import { writeMp4 } from './tag-mp4';

/** 可以修改的欄位，都是文字；曲目編號可以寫成「3/12」。 */
export const SONG_FIELDS = ['title', 'artist', 'album', 'albumArtist', 'track', 'year', 'genre'] as const;
export type SongField = (typeof SONG_FIELDS)[number];
export type SongTexts = Record<SongField, string>;

export interface Cover {
  mimeType: string;
  data: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

/** 只列出改過的欄位；空字串是清掉。沒有列出的資訊維持原樣。 */
export interface TagChange {
  texts: Partial<SongTexts>;
  /** null 是移除封面；沒有這個欄位時不動。 */
  cover?: Cover | null;
}

export type SongKind = 'MP3' | 'M4A' | 'FLAC' | 'OGG' | 'WAV';

export interface Song {
  kind: SongKind;
  texts: SongTexts;
  cover: Pick<Cover, 'mimeType' | 'data'> | null;
}

const KINDS: ReadonlyArray<[InputFormat, SongKind]> = [[MP3, 'MP3'], [MP4, 'M4A'], [QTFF, 'M4A'], [FLAC, 'FLAC'], [OGG, 'OGG'], [WAVE, 'WAV']];

/** 讀出目前的資訊；不能修改的檔案丟出原因。 */
export async function readSong(file: Blob): Promise<Song> {
  const input = new Input({ source: new BlobSource(file), formats: [...KINDS.map(([format]) => format), ADTS] });
  try {
    const format = await input.getFormat().catch(() => null);
    if (!format) throw new Error('只能修改 MP3、M4A、FLAC、OGG 與 WAV 的資訊');
    const kind = KINDS.find(([known]) => known === format)?.[1];
    if (!kind) throw new Error('AAC 檔存不了歌曲資訊，請先用「音訊轉檔」存成 M4A');
    const { title, artist, album, albumArtist, trackNumber, tracksTotal, date, genre, images = [] } = await input.getMetadataTags();
    const clean = (text = '') => text.replace(/\0+/g, ' ').trim();
    const cover = images.find((image) => image.kind === 'coverFront') ?? images[0];
    return {
      kind,
      texts: {
        title: clean(title),
        artist: clean(artist),
        album: clean(album),
        albumArtist: clean(albumArtist),
        track: trackNumber ? `${trackNumber}${tracksTotal ? `/${tracksTotal}` : ''}` : '',
        year: date && !Number.isNaN(date.getTime()) ? String(date.getUTCFullYear()) : '',
        genre: clean(genre),
      },
      cover: cover ? { mimeType: cover.mimeType, data: cover.data as Uint8Array<ArrayBuffer> } : null,
    };
  } finally {
    input.dispose();
  }
}

/** 換掉改過的資訊，其他資訊與聲音原封不動。 */
export async function writeSong(file: Blob, song: Song, change: TagChange): Promise<Blob> {
  const written = await {
    MP3: () => writeMp3(file, change, song.texts),
    M4A: () => writeMp4(file, change),
    FLAC: () => writeFlac(file, change),
    OGG: () => writeOgg(file, change),
    WAV: () => writeWav(file, change),
  }[song.kind]();
  // 有些檔案在別的地方多存了一份，改了也不會生效；讀回來確認，免得使用者以為改好了。
  const { texts, cover } = await readSong(written);
  const same = SONG_FIELDS.every((field) => texts[field] === (change.texts[field] ?? song.texts[field]));
  const expected = change.cover === undefined ? song.cover : change.cover;
  if (!same || cover?.data.length !== expected?.data.length) throw new Error('這個檔案的資訊格式比較特別，無法修改');
  return written;
}

/** 去掉頭尾空白；曲目編號寫成「03」時存成 3。 */
export const tidyField = (field: SongField, value: string): string => (field === 'track' ? value.replace(/\b0+(?=\d)/g, '') : value).trim();

/** 每個欄位能接受的寫法；不行時回傳原因。 */
export function fieldProblem(field: SongField, value: string): string {
  if (field === 'track' && value && !/^[1-9]\d{0,3}(\/[1-9]\d{0,3})?$/.test(value)) return '曲目編號請填數字，例如 3 或 3/12';
  if (field === 'year' && value && !/^[12]\d{3}$/.test(value)) return '年份請填四位數字';
  return '';
}

/** 從檔名猜歌名、演出者與曲目編號，例如「03 - 演出者 - 歌名.mp3」。 */
export function guessFromName(fileName: string): Partial<SongTexts> {
  const name = fileName.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  // 後面要有分隔或空白才算編號，「99次我愛他」不是第 99 首。
  const [, number, rest] = name.match(/^(\d{1,3})(?:\s*[-–.、)]\s*|\s+)(\S.*)$/) ?? [null, '', name];
  const parts = rest!.split(/\s+[-–—]\s+/).map((part) => part.trim()).filter(Boolean);
  const track = number && Number(number) > 0 ? { track: String(Number(number)) } : {};
  if (parts.length === 1) return { ...track, title: parts[0]! };
  if (parts.length === 2) return { ...track, artist: parts[0]!, title: parts[1]! };
  return { ...track, artist: parts[0]!, album: parts[1]!, title: parts.slice(2).join(' - ') };
}
