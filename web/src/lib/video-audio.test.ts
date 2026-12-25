import { readFile } from 'node:fs/promises';
import { AudioSampleSink, BlobSource, BufferTarget, EncodedAudioPacketSource, EncodedPacket, Input, MATROSKA, MkvOutputFormat, Output } from 'mediabunny';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { soundForCopy } from './video-audio';

const FRAME_BYTES = 256;
let tone: Uint8Array<ArrayBuffer>;

beforeAll(async () => {
  tone = new Uint8Array(await readFile('../crates/media-core/fixtures/tone.ac3'));
  vi.stubGlobal('window', { location: { href: 'http://localhost/' } });
  vi.stubGlobal('__WASM_VERSION__', 'test');
  vi.stubGlobal('fetch', async () => new Response(await readFile('public/wasm/media_wasm.wasm')));
});
afterAll(() => vi.unstubAllGlobals());

async function matroska(codec: 'ac3' | 'opus', change: (frame: Uint8Array<ArrayBuffer>, index: number) => Uint8Array<ArrayBuffer> = (frame) => frame) {
  const target = new BufferTarget();
  const output = new Output({ format: new MkvOutputFormat(), target });
  const source = new EncodedAudioPacketSource(codec);
  output.addAudioTrack(source);
  await output.start();
  for (let index = 0; index * FRAME_BYTES < tone.length; index++) {
    const frame = change(tone.slice(index * FRAME_BYTES, (index + 1) * FRAME_BYTES), index);
    await source.add(new EncodedPacket(frame, 'key', index * 0.032, 0.032), { decoderConfig: { codec: codec === 'ac3' ? 'ac-3' : 'opus', numberOfChannels: 1, sampleRate: 48_000 } });
  }
  await output.finalize();
  return new Input({ source: new BlobSource(new Blob([target.buffer!])), formats: [MATROSKA] });
}

async function read(input: Input) {
  const samples = [];
  for await (const sample of new AudioSampleSink((await input.getPrimaryAudioTrack())!).samples()) {
    const data = new Float32Array(sample.numberOfFrames);
    sample.copyTo(data, { planeIndex: 0, format: 'f32-planar' });
    samples.push({ at: sample.timestamp, channels: sample.numberOfChannels, rate: sample.sampleRate, peak: Math.max(...data.map(Math.abs)), length: data.length });
    sample.close();
  }
  return samples;
}

it('decodes AC-3, which most browsers cannot', async () => {
  const samples = await read(await matroska('ac3'));
  expect(samples).toHaveLength(5);
  for (const [index, { at, channels, rate, peak, length }] of samples.entries()) {
    expect([channels, rate, length]).toEqual([1, 48_000, 1536]);
    expect(at).toBeCloseTo(index * 0.032, 2);
    expect(peak).toBeCloseTo(0.125, 2);
  }
});

it('puts silence of the same length in place of damaged sound', async () => {
  const samples = await read(await matroska('ac3', (frame, index) => (index === 2 ? new Uint8Array(FRAME_BYTES) : frame)));
  expect(samples.map(({ length }) => length)).toEqual([1536, 1536, 1536, 1536, 1536]);
  expect(samples[2]!.peak).toBe(0);
  expect(samples[4]!.peak).toBeCloseTo(0.125, 2);
});

it('copies sound that plays everywhere or cannot be read', async () => {
  const opus = await matroska('opus');
  expect(await soundForCopy(opus, 'mkv', ['opus'], 128_000)).toEqual({ audio: {}, copy: { mode: 'forced' } });
  // 這裡沒有解碼器，讀不到就照原樣放進去。
  expect(await soundForCopy(opus, 'mp4', [], 128_000)).toEqual({ audio: {}, copy: { mode: 'forced' } });
});

it('compresses AC-3 again for MP4, but keeps it in MKV', async () => {
  vi.stubGlobal('AudioEncoder', { isConfigSupported: async ({ codec }: AudioEncoderConfig) => ({ supported: codec === 'opus' }) });
  const input = await matroska('ac3');
  const mp4 = await soundForCopy(input, 'mp4', [], 128_000);
  expect([mp4.copy.mode, mp4.audio.codec]).toEqual(['preferred', 'opus']);
  expect(await soundForCopy(input, 'mkv', ['ac3', 'opus'], 128_000)).toEqual({ audio: {}, copy: { mode: 'forced' } });
});
