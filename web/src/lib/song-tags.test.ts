import {
  ALL_FORMATS, BlobSource, BufferTarget, EncodedAudioPacketSource, EncodedPacket, EncodedPacketSink, Input, type MetadataTags, Mp3OutputFormat, Mp4OutputFormat,
  OggOutputFormat, Output, type AudioCodec, type OutputFormat, WavOutputFormat,
} from 'mediabunny';
import { describe, expect, it } from 'vitest';
import { fieldProblem, guessFromName, readSong, tidyField, writeSong, type Cover } from './song-tags';
import { concat, u32be } from './tag-bytes';

const RATE = 48_000;
const cover: Cover = { mimeType: 'image/jpeg', data: Uint8Array.from({ length: 200_000 }, (_, at) => (at * 31) & 0xff), width: 500, height: 400 };
const OLD: MetadataTags = {
  title: '原本的歌名', artist: 'Artist', album: '專輯', albumArtist: '合輯', trackNumber: 3, tracksTotal: 12, genre: 'Pop', date: new Date('2019-05-01'),
};

/** 每種格式各做一個小檔案；內容是假的，只要包裝正確就能讀回來。 */
const KINDS: Record<string, { format: () => OutputFormat; codec: AudioCodec; keep: MetadataTags['raw']; frame?: (index: number) => Uint8Array; description?: Uint8Array }> = {
  MP3: {
    format: () => new Mp3OutputFormat({ xingHeader: false }), codec: 'mp3', keep: { TCOM: '作曲人' },
    // MPEG-1 第三層、128 kbps、48 kHz，一格 384 個位元組。
    frame: (index) => Uint8Array.from({ length: 384 }, (_, at) => [0xff, 0xfb, 0x94, 0][at] ?? (at * 7 + index) & 0x7f),
  },
  'M4A，資訊在前面': { format: () => new Mp4OutputFormat({ fastStart: 'in-memory' }), codec: 'aac', keep: { '©wrt': '作曲人' }, description: Uint8Array.of(0x11, 0x90) },
  'M4A，資訊在後面': { format: () => new Mp4OutputFormat({ fastStart: false }), codec: 'aac', keep: { '©wrt': '作曲人' }, description: Uint8Array.of(0x11, 0x90) },
  OGG: {
    format: () => new OggOutputFormat(), codec: 'opus', keep: { COMPOSER: '作曲人' },
    description: Uint8Array.of(...new TextEncoder().encode('OpusHead'), 1, 2, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0),
    frame: (index) => Uint8Array.from({ length: 300 }, (_, at) => (at === 0 ? 0xfc : (at + index) & 0xff)),
  },
  WAV: { format: () => new WavOutputFormat(), codec: 'pcm-s16', keep: { ICOP: 'someone' } },
};

async function makeSong(name: string, tags: MetadataTags): Promise<Blob> {
  const { format, codec, keep, frame = (index) => new Uint8Array(960 * 4).fill(index), description } = KINDS[name]!;
  const output = new Output({ format: format(), target: new BufferTarget() });
  const source = new EncodedAudioPacketSource(codec);
  output.addAudioTrack(source);
  output.setMetadataTags({ ...tags, raw: keep });
  await output.start();
  const seconds = codec === 'mp3' ? 1152 / RATE : codec === 'aac' ? 1024 / RATE : 0.02;
  for (let index = 0; index < 30; index++) {
    await source.add(new EncodedPacket(frame(index), 'key', index * seconds, seconds), {
      decoderConfig: { codec: { mp3: 'mp3', aac: 'mp4a.40.2', opus: 'opus' }[codec as 'mp3'] ?? 'pcm-s16', sampleRate: RATE, numberOfChannels: 2, description },
    });
  }
  await output.finalize();
  return new Blob([(output.target as BufferTarget).buffer!]);
}

async function readAudio(file: Blob): Promise<number[][]> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const sink = new EncodedPacketSink((await input.getPrimaryAudioTrack())!);
  const packets: number[][] = [];
  for await (const packet of sink.packets()) packets.push([packet.timestamp, ...packet.data]);
  return packets;
}

const readRaw = async (file: Blob) => (await new Input({ source: new BlobSource(file), formats: ALL_FORMATS }).getMetadataTags()).raw!;
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

describe.each(Object.keys(KINDS))('%s', (name) => {
  it('changes only what was edited and keeps the sound as it was', async () => {
    const file = await makeSong(name, name === 'WAV' ? { title: 'Old', artist: 'Artist', date: OLD.date } : OLD);
    const before = await readAudio(file);
    expect(before.length).toBeGreaterThan(0);
    const song = await readSong(file);
    if (name !== 'WAV') expect(song.texts).toEqual({ title: '原本的歌名', artist: 'Artist', album: '專輯', albumArtist: '合輯', track: '3/12', year: '2019', genre: 'Pop' });

    const first = await writeSong(file, song, { texts: { title: '新的歌名', track: '7', year: '2024' }, cover });
    const changed = await readSong(first);
    expect(changed.texts).toEqual({ ...song.texts, title: '新的歌名', track: '7', year: '2024' });
    expect(changed.cover?.data).toEqual(cover.data);
    expect(await readAudio(first)).toEqual(before);
    const [key, value] = Object.entries(KINDS[name]!.keep!)[0]!;
    expect((await readRaw(first))[key]).toBe(value);

    // 清掉之後要真的不見，封面也是。
    const second = await writeSong(first, changed, { texts: { title: '', artist: '', track: '' }, cover: null });
    const cleared = await readSong(second);
    expect(cleared.texts).toEqual({ ...changed.texts, title: '', artist: '', track: '' });
    expect(cleared.cover).toBeNull();
    expect(await readAudio(second)).toEqual(before);
  });

  it('adds information to a file without any', async () => {
    const file = await makeSong(name, {});
    const song = await readSong(file);
    const written = await writeSong(file, song, { texts: { title: 'Plain', albumArtist: '合輯' } });
    expect((await readSong(written)).texts).toMatchObject({ title: 'Plain', albumArtist: '合輯', artist: '' });
    expect(await readAudio(written)).toEqual(await readAudio(file));
  });
});

describe('FLAC', () => {
  // 串流資訊 34 個位元組：區塊大小 4096、48 kHz、立體聲、16 位元。
  const streamInfo = Uint8Array.from({ length: 34 }, (_, at) => ({ 0: 0x10, 2: 0x10, 10: 0x0b, 11: 0xb8, 12: 0x02, 13: 0xf0 })[at] ?? 0);
  const block = (type: number, body: Uint8Array) => concat([u32be((type << 24) | body.length), body]);
  const sound = Uint8Array.from({ length: 500 }, (_, at) => (at < 2 ? [0xff, 0xf8][at]! : at & 0xff));
  const song = { kind: 'FLAC', texts: { title: '', artist: '', album: '', albumArtist: '', track: '', year: '', genre: '' }, cover: null } as const;

  it('replaces the comments and the picture, and leaves the other blocks and the sound', async () => {
    const extra = block(2, new TextEncoder().encode('APPLdata'));
    const file = new Blob([new TextEncoder().encode('fLaC'), block(0, streamInfo), extra, block(0x81, new Uint8Array(100)), sound]);
    const written = await writeSong(file, song, { texts: { title: '歌名', track: '2/9' }, cover });
    expect(await readSong(written)).toMatchObject({ texts: { title: '歌名', track: '2/9' }, cover: { data: cover.data } });
    const bytes = await bytesOf(written);
    expect(bytes.subarray(-sound.length)).toEqual(sound);
    expect(new TextDecoder('latin1').decode(bytes)).toContain('APPLdata');
    const smaller = await bytesOf(await writeSong(written, await readSong(written), { texts: { title: 'A' }, cover: null }));
    expect(smaller.length).toBeLessThan(700);
  });
});

describe('ID3', () => {
  const latin = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
  const sound = concat(Array.from({ length: 20 }, (_, index) => KINDS.MP3!.frame!(index)));
  const safe = (value: number) => Uint8Array.of((value >> 21) & 127, (value >> 14) & 127, (value >> 7) & 127, value & 127);
  const tag = (version: number, flags: number, body: Uint8Array) => concat([latin('ID3'), Uint8Array.of(version, 0, flags), safe(body.length), body]);
  const edit = async (parts: Uint8Array[], texts = { artist: '新的演出者' }) => {
    const file = new Blob(parts as BlobPart[]);
    const written = await writeSong(file, await readSong(file), { texts });
    expect((await bytesOf(written)).subarray(-sound.length)).toEqual(sound);
    return written;
  };

  it('upgrades the old three-letter names and pictures', async () => {
    const old = (name: string, body: Uint8Array) => concat([latin(name), u32be(body.length).subarray(1), body]);
    const picture = concat([latin('\0PNG\x03\0'), Uint8Array.of(1, 2, 3)]);
    const written = await edit([tag(2, 0, concat([old('TT2', latin('\0Title')), old('PIC', picture)])), sound]);
    expect(await readSong(written)).toMatchObject({ texts: { title: 'Title', artist: '新的演出者' }, cover: { mimeType: 'image/png', data: Uint8Array.of(1, 2, 3) } });
  });

  it('reads tags that avoid looking like sound, and tags with a wrong length', async () => {
    // 內容是 FF FE（UTF-16 的開頭）；多塞的 00 要拿掉才讀得對。
    const title = Uint8Array.of(1, 0xff, 0, 0xfe, 0x4c, 0x6b);
    const frame = concat([latin('TIT2'), u32be(title.length - 1), Uint8Array.of(0, 0), title]);
    expect((await readSong(await edit([tag(3, 0x80, frame), sound]))).texts.title).toBe('歌');

    const long = 'x'.repeat(200);
    const wrong = concat([latin('TIT2'), u32be(201), Uint8Array.of(0, 0), latin(`\0${long}`), latin('TALB'), u32be(3), Uint8Array.of(0, 0), latin('\0ab')]);
    expect((await readSong(await edit([tag(4, 0, wrong), sound]))).texts).toMatchObject({ title: long, album: 'ab' });
  });

  it('moves the tag at the end to the front', async () => {
    const field = (text: string, length: number) => latin(text.padEnd(length, '\0'));
    const end = concat([latin('TAG'), field('Old Title', 30), field('Old Artist', 30), field('Album', 30), latin('1999'), field('note', 28), Uint8Array.of(0, 5, 17)]);
    const written = await edit([sound, end], { artist: 'New' });
    expect((await readSong(written)).texts).toMatchObject({ title: 'Old Title', artist: 'New', album: 'Album', year: '1999', track: '5', genre: 'Rock' });
    expect((await readRaw(written)).COMM).toBeTruthy();
  });

  it('writes nothing when everything is cleared', async () => {
    const file = new Blob([tag(3, 0, concat([latin('TIT2'), u32be(2), Uint8Array.of(0, 0), latin('\0A')])), sound] as BlobPart[]);
    const written = await writeSong(file, await readSong(file), { texts: { title: '' } });
    expect(await bytesOf(written)).toEqual(sound);
  });
});

it('explains which files cannot be changed', async () => {
  await expect(readSong(new Blob(['not a song']))).rejects.toThrow('只能修改 MP3、M4A、FLAC、OGG 與 WAV 的資訊');
  const adts = concat(Array.from({ length: 10 }, () => concat([Uint8Array.of(0xff, 0xf1, 0x4c, 0x80, 0x02, 0x1f, 0xfc), new Uint8Array(9)])));
  await expect(readSong(new Blob([adts]))).rejects.toThrow('AAC 檔存不了歌曲資訊');
});

it.each([
  ['03 - 演出者 - 歌名.mp3', { track: '3', artist: '演出者', title: '歌名' }],
  ['演出者 - 專輯 - 歌名.flac', { artist: '演出者', album: '專輯', title: '歌名' }],
  ['01. Song Name.m4a', { track: '1', title: 'Song Name' }],
  ['12 歌名.mp3', { track: '12', title: '歌名' }],
  ['99次的歌.mp3', { title: '99次的歌' }],
  ['Artist_-_Title.mp3', { artist: 'Artist', title: 'Title' }],
  ['A-Lin.mp3', { title: 'A-Lin' }],
])('guesses from the file name %s', (name, expected) => {
  expect(guessFromName(name)).toEqual(expected);
});

it('checks and tidies the fields', () => {
  expect(tidyField('track', ' 03/012 ')).toBe('3/12');
  expect(tidyField('title', ' 007 ')).toBe('007');
  expect([fieldProblem('track', '3/12'), fieldProblem('track', ''), fieldProblem('year', '2024'), fieldProblem('title', 'x')]).toEqual(['', '', '', '']);
  expect(fieldProblem('track', 'A1')).toContain('曲目編號');
  expect(fieldProblem('year', '24')).toContain('年份');
});
