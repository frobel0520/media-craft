import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoOutputFormatId } from './video-compress';
import { transcodeVideo, type TranscodeRequest, type VideoRunResult } from './video-runner';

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
