import { afterEach, expect, it, vi } from 'vitest';
import { estimateAudioBytes, findSupportedFormats, suggestBitrate, suggestFormat } from './audio-format';

afterEach(() => vi.unstubAllGlobals());

it('offers only what needs no browser encoder without WebCodecs', async () => {
  vi.stubGlobal('AudioEncoder', undefined);
  expect([...await findSupportedFormats()]).toEqual(['mp3', 'wav']);
});

it('asks the browser about each format and treats an error as unsupported', async () => {
  vi.stubGlobal('AudioEncoder', {
    isConfigSupported: async ({ codec }: { codec: string }) => {
      if (codec === 'opus') throw new TypeError('unknown codec');
      return { supported: codec === 'mp4a.40.2' };
    },
  });
  expect([...await findSupportedFormats()].sort()).toEqual(['m4a', 'm4r', 'mp3', 'wav']);
});

it('estimates the size from the length and the bitrate', () => {
  const source = { sampleRate: 44_100, channels: 2 };
  expect(estimateAudioBytes('wav', 10, 128_000, source)).toBe(44 + 1_764_000);
  expect(estimateAudioBytes('opus', 10, 128_000, source)).toBe(160_000);
});

it.each([
  ['song.mp3', 192_000, 'mp3', 192_000],
  ['song.mp3', 131_000, 'mp3', 128_000],
  ['song.mp3', 256_000, 'mp3', 320_000],
  ['song.ogg', 320_000, 'm4a', 192_000],
  ['memo.m4a', 48_000, 'm4a', 64_000],
  ['studio.WAV', 1_411_000, 'wav', 192_000],
  ['old.wav', 128_000, 'wav', 192_000],
  ['live.flac', 350_000, 'wav', 192_000],
  ['lossless.m4a', 900_000, 'wav', 192_000],
])('suggests a format for %s at %i bits per second', (name, bitsPerSecond, formatId, bitrate) => {
  const bytes = (bitsPerSecond * 60) / 8;
  expect(suggestFormat(name, bytes, 60)).toBe(formatId);
  expect(suggestBitrate(suggestFormat(name, bytes, 60), name, bytes, 60)).toBe(bitrate);
});

it.each([
  ['memo.m4a', 64_000, 128_000], ['memo.m4a', 32_000, 64_000], ['song.m4a', 256_000, 320_000], ['song.mp3', 128_000, 128_000], ['cd.flac', 900_000, 192_000],
])('gives %s at %i bits per second enough room as MP3', (name, bitsPerSecond, bitrate) => {
  expect(suggestBitrate('mp3', name, (bitsPerSecond * 60) / 8, 60)).toBe(bitrate);
});
