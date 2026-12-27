import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoOutputFormatId } from './video-compress';
import { runExtractAudio, runVideoToGif, transcodeVideo, type GifConvertRequest, type TranscodeRequest, type VideoRunResult } from './video-runner';

const result = (fileName: string) => ({ fileName }) as VideoRunResult;
const allFast = new Set<VideoOutputFormatId>(['mp4-h264']);

function setup(change: Partial<TranscodeRequest> = {}) {
  let abort = () => undefined as void;
  const req = {
    formatId: 'mp4-h264',
    speed: 1,
    onProgress: vi.fn(),
    registerAbort: (fn: () => void) => (abort = fn),
    ...change,
  } as unknown as TranscodeRequest;
  const engines = {
    fast: vi.fn(async (_req: TranscodeRequest): Promise<VideoRunResult | null> => result('fast')),
    realtime: vi.fn(async (_req: TranscodeRequest): Promise<VideoRunResult | null> => result('realtime')),
  };
  return { req, engines, abort: () => abort() };
}

describe('transcodeVideo', () => {
  beforeEach(() => vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true }));
  afterEach(() => vi.unstubAllGlobals());

  it.each([1, 2])('uses the fast engine at %sx when the browser can encode the format', async (speed) => {
    const { req, engines } = setup({ speed });
    expect(await transcodeVideo(req, allFast, engines)).toEqual(result('fast'));
    expect(engines.realtime).not.toHaveBeenCalled();
  });

  it('records in real time for formats the browser cannot encode directly', async () => {
    const { req, engines } = setup();
    expect(await transcodeVideo(req, new Set(), engines)).toEqual(result('realtime'));
    expect(engines.fast).not.toHaveBeenCalled();
  });

  it('falls back to recording when the fast engine fails', async () => {
    const { req, engines } = setup();
    engines.fast.mockRejectedValue(new Error('undecodable'));
    expect(await transcodeVideo(req, allFast, engines)).toEqual(result('realtime'));
    expect(req.onProgress).toHaveBeenLastCalledWith(0);
  });

  it('reports the original failure when recording cannot produce the format either', async () => {
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => false });
    const { req, engines } = setup();
    engines.fast.mockRejectedValue(new Error('undecodable'));
    await expect(transcodeVideo(req, allFast, engines)).rejects.toThrow('undecodable');
  });

  it('never records a video with the middle cut out, and says what to do instead', async () => {
    const { req, engines } = setup({ kept: [{ startSec: 0, endSec: 3 }, { startSec: 5, endSec: 9 }] });
    await expect(transcodeVideo(req, new Set(), engines)).rejects.toThrow('不能剪掉中間，請改選其他輸出格式');
    engines.fast.mockRejectedValue(new Error('undecodable'));
    await expect(transcodeVideo(req, allFast, engines)).rejects.toThrow('剪不了這部影片的中間');
    expect(engines.realtime).not.toHaveBeenCalled();
  });

  it('never records a timelapse, which players cannot play that fast', async () => {
    const { req, engines } = setup({ speed: 8 });
    await expect(transcodeVideo(req, new Set(), engines)).rejects.toThrow('不能加快超過 2 倍，請改選其他輸出格式');
    engines.fast.mockRejectedValue(new Error('undecodable'));
    await expect(transcodeVideo(req, allFast, engines)).rejects.toThrow('不能替這部影片縮時');
    expect(engines.realtime).not.toHaveBeenCalled();
  });

  it('never starts recording after the user cancels', async () => {
    const { req, engines, abort } = setup();
    engines.fast.mockImplementation(async () => {
      abort();
      throw new Error('aborted');
    });
    expect(await transcodeVideo(req, allFast, engines)).toBeNull();
    expect(engines.realtime).not.toHaveBeenCalled();
  });

  it('stops an engine that registers after the user already cancelled', async () => {
    const { req, engines, abort } = setup();
    const stopEngine = vi.fn();
    engines.fast.mockImplementation(async (inner) => {
      abort();
      inner.registerAbort(stopEngine);
      return null;
    });
    await transcodeVideo(req, allFast, engines);
    expect(stopEngine).toHaveBeenCalledTimes(1);
  });
});

it('waits for a picture before drawing the first GIF frame, even when the browser says it is ready', async () => {
  let at = 0;
  let hasPicture = false;
  const listeners = new Map<string, () => void>();
  const video = {
    videoWidth: 4, videoHeight: 2, duration: 1, readyState: 4, pause: () => undefined, onloadedmetadata: () => undefined,
    set src(value: string) { if (value) queueMicrotask(() => this.onloadedmetadata()); },
    get currentTime() { return at; },
    set currentTime(next: number) {
      at = next;
      queueMicrotask(() => {
        hasPicture = true;
        listeners.get('seeked')?.();
      });
    },
    addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
    removeEventListener: (name: string) => listeners.delete(name),
  };
  const drawn: boolean[] = [];
  const context = new Proxy({} as Record<string, unknown>, {
    get: (target, name) => target[name as string] ?? (name === 'drawImage' ? () => drawn.push(hasPicture)
      : name === 'getImageData' ? () => ({ data: new Uint8ClampedArray(4 * 2 * 4).fill(drawn.length) }) : () => undefined),
  });
  const canvas = { width: 0, height: 0, getContext: () => Object.assign(context, { canvas }) };
  vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
  vi.stubGlobal('document', { createElement: (name: string) => (name === 'video' ? video : canvas) });
  const sent: unknown[] = [];
  const terminate = vi.fn();
  vi.stubGlobal('window', { location: { href: 'https://example.com/' } });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:moving' }));
  vi.stubGlobal('Worker', class {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    terminate = terminate;
    postMessage(message: { pixels: ArrayBuffer; ms: number } | { output: object } | null) {
      sent.push(message && ('ms' in message ? [new Uint8Array(message.pixels)[0], message.ms, at] : message.output));
      queueMicrotask(() => this.onmessage?.({ data: message ? { type: 'progress', count: 1 } : { type: 'edited', buffer: new ArrayBuffer(7), info: {} } }));
    }
  });
  let output: VideoRunResult | null = null;
  try {
    output = await runVideoToGif({
      videoUrl: 'blob:clip', baseName: 'clip', target: 'webp', maxWidth: 0, fps: 3, speed: 1, trimStartSec: 0, trimEndSec: 1, durationSec: 1,
      rotation: 0, flipH: false, flipV: false, crop: null, color: null, redactions: [], mark: null, subtitles: null, onProgress: vi.fn(), registerAbort: vi.fn(),
    } satisfies GifConvertRequest);
  } finally {
    vi.unstubAllGlobals();
  }
  expect(drawn).toEqual([true, true, true]);
  // 每一格取中間的畫面，時間加起來和片段一樣長；存好一格才畫下一格。
  expect(sent).toEqual([
    { target: 'webp', quality: 0.85, size: { width: 4, height: 2 }, plays: 0 },
    [1, 333, expect.closeTo(1 / 6)], [2, 334, 0.5], [3, 333, expect.closeTo(5 / 6)], null,
  ]);
  expect(output).toMatchObject({ fileName: 'clip-craft.webp', mimeType: 'image/webp', byteLength: 7 });
  expect(terminate).toHaveBeenCalled();
});

it('keeps every channel when saving surround sound, so voices in the middle are not lost', async () => {
  const plane = (value: number) => new Float32Array(100).fill(value);
  const planes = [plane(0), plane(0), plane(0.5), plane(0), plane(0), plane(0)];
  const sound = { length: 100, sampleRate: 100, duration: 1, numberOfChannels: 6, getChannelData: (index: number) => planes[index] };
  vi.stubGlobal('AudioContext', class { decodeAudioData = async () => sound; close = async () => undefined; });
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:sound' });
  const encodeWav = vi.fn(async (_pcm: ArrayBuffer, _rate: number, _channels: number) => new ArrayBuffer(8));
  try {
    const output = await runExtractAudio({
      file: { arrayBuffer: async () => new ArrayBuffer(1) } as File, baseName: 'clip', trimStartSec: 0, trimEndSec: 2, durationSec: 2,
      formatId: 'wav', bitrate: 128_000, encodeWav, onProgress: vi.fn(), registerAbort: vi.fn(),
    });
    expect(output).toMatchObject({ fileName: 'clip-audio.wav', mimeType: 'audio/wav' });
  } finally {
    vi.unstubAllGlobals();
  }
  const [pcm, rate, channels] = encodeWav.mock.calls[0]!;
  expect([rate, channels, pcm.byteLength]).toEqual([100, 6, 1200]);
  expect([...new Int16Array(pcm, 0, 6)]).toEqual([0, 0, 16384, 0, 0, 0]);
});
