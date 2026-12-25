import { readFile } from 'node:fs/promises';
import { ALL_FORMATS, AudioSample, AudioSampleSource, BufferSource, BufferTarget, EncodedPacketSink, Input, Mp3OutputFormat, Output } from 'mediabunny';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Mp3Request, Mp3Response } from '../workers/mp3.worker';
import { MP3_FRAME_SAMPLES, splitMp3Frames } from './mp3-frames';
import './mp3-sound';

/** 用真正的 Worker 程式與核心，只是跑在同一個執行緒。 */
let requests: Mp3Request[];
beforeEach(async () => {
  requests = [];
  vi.resetModules();
  vi.stubGlobal('window', { location: { href: 'https://example.com/' } });
  vi.stubGlobal('__WASM_VERSION__', 'test');
  vi.stubGlobal('fetch', async () => new Response(await readFile('public/wasm/media_wasm.wasm')));
  let answer: (message: { data: Mp3Response }) => void;
  const scope = { postMessage: (data: Mp3Response) => answer({ data }), onmessage: null as ((event: { data: Mp3Request }) => void) | null };
  vi.stubGlobal('self', scope);
  await import('../workers/mp3.worker');
  vi.stubGlobal('Worker', class {
    onmessage!: (message: { data: Mp3Response }) => void;
    constructor() { answer = (message) => this.onmessage(message); }
    postMessage(data: Mp3Request) {
      requests.push(data);
      scope.onmessage!({ data });
    }
    terminate() {}
  });
});
afterEach(() => vi.unstubAllGlobals());

async function encode(seconds: number, sampleRate: number, bitrate: number, channels = 2): Promise<ArrayBuffer> {
  const target = new BufferTarget();
  const output = new Output({ format: new Mp3OutputFormat(), target });
  const source = new AudioSampleSource({ codec: 'mp3', bitrate });
  output.addAudioTrack(source);
  output.setMetadataTags({ title: '歌名' });
  await output.start();
  for (let start = 0; start < seconds; start += 1) {
    const frames = Math.round(Math.min(1, seconds - start) * sampleRate);
    const data = Float32Array.from({ length: frames * channels }, (_, at) => Math.sin((at % frames) * 0.06) * 0.5);
    using sample = new AudioSample({ data, format: 'f32-planar', numberOfChannels: channels, sampleRate, timestamp: start });
    await source.add(sample);
  }
  source.close();
  await output.finalize();
  return target.buffer!;
}

it.each([[2.5, 44_100, 128_000, 2], [1, 48_000, 320_000, 2], [0.01, 32_000, 64_000, 1]])('writes %f s at %i Hz and %i bits per second', async (seconds, sampleRate, bitrate, channels) => {
  const bytes = await encode(seconds, sampleRate, bitrate, channels);
  using input = new Input({ formats: ALL_FORMATS, source: new BufferSource(bytes) });
  expect((await input.getMetadataTags()).title).toBe('歌名');
  const track = (await input.getPrimaryAudioTrack())!;
  expect([track.codec, track.sampleRate, track.numberOfChannels]).toEqual(['mp3', sampleRate, channels]);
  // 結尾最多多出一格多，不會少。
  const length = await track.computeDuration();
  expect(length).toBeGreaterThanOrEqual(seconds - 1e-6);
  expect(length).toBeLessThan(seconds + (2 * MP3_FRAME_SAMPLES + 1057) / sampleRate);
  let size = 0;
  let packets = 0;
  for await (const packet of new EncodedPacketSink(track).packets()) {
    size += packet.byteLength;
    packets += 1;
  }
  expect(size / packets / ((bitrate / 8) * MP3_FRAME_SAMPLES / sampleRate)).toBeCloseTo(1, 1);
});

it('reports a problem in the encoder instead of waiting forever', async () => {
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
  await expect(encode(1, 44_100, 128_000)).rejects.toThrow();
  expect(requests.map(({ type }) => type)).toEqual(['open']);
});

it('refuses to cut something that is not MP3', () => {
  expect(splitMp3Frames(new Uint8Array(0))).toEqual([]);
  expect(() => splitMp3Frames(Uint8Array.of(1, 2, 3, 4))).toThrow('MP3 的內容不完整');
});
