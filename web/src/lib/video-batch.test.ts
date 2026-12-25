import { beforeEach, describe, expect, it, vi } from 'vitest';
import { describeBatchProblem, describeRemaining, processBatchVideo, settingsKey, type BatchSettings } from './video-batch';
import type { VideoInfo } from './video-problem';
import type { TranscodeRequest } from './video-runner';

const { runExtractAudio, transcodeVideo, transcodeWithSound } = vi.hoisted(() => ({ runExtractAudio: vi.fn(), transcodeVideo: vi.fn(), transcodeWithSound: vi.fn() }));
vi.mock('./video-sound', () => ({ transcodeWithSound }));
vi.mock('./video-runner', () => ({ runExtractAudio, transcodeVideo }));

const settings: BatchSettings = {
  kind: 'video', compression: 'percent', targetPercent: 60, targetMb: 10, formatId: 'mp4-h264', maxWidth: 0, fps: 0, speed: 1, keepAudio: true,
  audioFormatId: 'm4a', audioBitrate: 128_000, loudness: null, denoise: null,
};
const info: VideoInfo = { codec: 'avc', decodable: true, hasAudio: true, audioDecodable: true, width: 1920, height: 1080, durationSec: 60 };
const video = (name: string, megabytes: number) => Object.defineProperty(new File(['x'], name), 'size', { value: megabytes * 1_000_000 });
const output = (byteLength: number) => ({ blob: new Blob(), url: 'blob:out', fileName: 'out.mp4', byteLength, mimeType: 'video/mp4', durationMs: 1 });
const job = { fastFormats: new Set(['mp4-h264'] as const), encodeWav: vi.fn(), onProgress: vi.fn(), onStage: vi.fn(), registerAbort: vi.fn() };
const requested = () => transcodeVideo.mock.calls[0]![0] as TranscodeRequest;

beforeEach(() => {
  transcodeVideo.mockReset().mockImplementation(async () => output(1_000_000));
  runExtractAudio.mockReset().mockImplementation(async () => output(1000));
  URL.createObjectURL = vi.fn(() => 'blob:in');
  URL.revokeObjectURL = vi.fn();
});

describe('settingsKey', () => {
  it('changes only when a setting that matters changes', () => {
    const key = settingsKey(settings);
    expect(settingsKey({ ...settings, targetMb: 99, audioFormatId: 'wav' })).toBe(key);
    expect(settingsKey({ ...settings, targetPercent: 40 })).not.toBe(key);
    expect(settingsKey({ ...settings, compression: 'size', targetPercent: 40 })).toBe(settingsKey({ ...settings, compression: 'size' }));
    expect(settingsKey({ ...settings, kind: 'audio', speed: 2 })).toBe(settingsKey({ ...settings, kind: 'audio' }));
    expect(settingsKey({ ...settings, kind: 'audio', audioFormatId: 'wav', audioBitrate: 1 })).toBe(settingsKey({ ...settings, kind: 'audio', audioFormatId: 'wav' }));
  });
});

describe('describeBatchProblem', () => {
  it('finds the videos that cannot be handled before starting', () => {
    const file = video('a.mp4', 50);
    expect(describeBatchProblem(file, info, settings)).toBe('');
    expect(describeBatchProblem(file, { ...info, decodable: false, codec: 'hevc' }, settings)).toContain('HEVC');
    expect(describeBatchProblem(file, { ...info, codec: undefined }, settings)).toContain('沒有影像');
    expect(describeBatchProblem(file, { ...info, decodable: false }, { ...settings, kind: 'audio' })).toBe('');
    expect(describeBatchProblem(file, { ...info, hasAudio: false }, { ...settings, kind: 'audio' })).toBe('這部影片沒有聲音');
  });

  it('says how large the limit must be, unless the original already fits', () => {
    const small: BatchSettings = { ...settings, compression: 'size', targetMb: 1 };
    expect(describeBatchProblem(video('a.mp4', 50), info, small)).toBe('這部影片至少要 2.0 MB 才看得清楚，請提高檔案大小上限');
    expect(describeBatchProblem(video('a.mp4', 0.9), info, small)).toBe('');
    // 加快之後變短，就放得下了。
    expect(describeBatchProblem(video('a.mp4', 50), info, { ...small, targetMb: 1.2, speed: 2 })).toBe('');
  });
});

describe('processBatchVideo', () => {
  it('works out the bit rate from each file', async () => {
    await processBatchVideo(video('trip.day1.mov', 60), info, settings, job);
    expect(requested()).toMatchObject({ baseName: 'trip.day1', keepAudio: true, keepQuality: false, trimEndSec: 60, videoBitsPerSecond: 4_672_000 });
    transcodeVideo.mockClear();
    await processBatchVideo(video('b.mov', 30), { ...info, hasAudio: false }, settings, job);
    expect(requested()).toMatchObject({ keepAudio: false, audioBitsPerSecond: 0, videoBitsPerSecond: 2_400_000 });
    // 影片網址用完就釋放。
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:in');
  });

  it('only copies a video that already fits', async () => {
    const limit: BatchSettings = { ...settings, compression: 'size' };
    expect(await processBatchVideo(video('A.MOV', 9), info, limit, job)).toMatchObject({ byteLength: 1_000_000, note: '原檔就在 10 MB 以內，畫質不變' });
    expect(transcodeVideo).toHaveBeenCalledTimes(1);
    expect(requested()).toMatchObject({ keepQuality: true, maxWidth: 0, fps: 0 });
    for (const [name, change, about] of [['a.mp4', { speed: 2 }, {}], ['a.mp4', { maxWidth: 1280 }, {}], ['a.mp4', { fps: 30 }, {}], ['a.mp4', {}, { codec: 'hevc' }]] as const) {
      transcodeVideo.mockClear();
      const result = await processBatchVideo(video(name, 9), { ...info, ...about }, { ...limit, ...change }, job);
      expect(result!.note).toBeUndefined();
      expect(requested().keepQuality).toBe(false);
    }
  });

  it('compresses after all when the copy turns out too large', async () => {
    transcodeVideo.mockImplementationOnce(async () => output(11_000_000));
    const result = await processBatchVideo(video('a.mp4', 9.9), info, { ...settings, compression: 'size' }, job);
    expect(result!.note).toBeUndefined();
    expect(transcodeVideo.mock.calls.map(([request]) => (request as TranscodeRequest).keepQuality)).toEqual([true, false]);
  });

  it('copies instead when compressing makes it larger', async () => {
    transcodeVideo.mockImplementationOnce(async () => ({ ...output(900_000), url: 'blob:larger' })).mockImplementationOnce(async () => output(500_000));
    expect(await processBatchVideo(video('a.mp4', 0.5), info, settings, job)).toMatchObject({ byteLength: 500_000, note: expect.stringContaining('變大') });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:larger');
    // 換編碼是使用者要的，變大也照樣輸出；選「原畫質」時本來就可能變大。
    for (const [codec, compression] of [['vp9', 'percent'], ['avc', 'source']] as const) {
      transcodeVideo.mockClear();
      expect((await processBatchVideo(video('a.mp4', 0.5), { ...info, codec }, { ...settings, compression }, job))!.note).toBeUndefined();
      expect(transcodeVideo).toHaveBeenCalledTimes(1);
    }
  });

  it('stops for good when cancelled during the first of two passes', async () => {
    transcodeVideo.mockImplementationOnce(async (request: TranscodeRequest) => {
      request.registerAbort(() => undefined);
      job.registerAbort.mock.calls.at(-1)![0]();
      return null;
    });
    expect(await processBatchVideo(video('a.mp4', 9), info, { ...settings, compression: 'size' }, job)).toBeNull();
    expect(transcodeVideo).toHaveBeenCalledTimes(1);
  });

  it('tells when the limit could not be reached', async () => {
    transcodeVideo.mockImplementation(async () => output(20_000_000));
    const result = await processBatchVideo(video('a.mp4', 50), info, { ...settings, compression: 'size' }, job);
    expect(result).toMatchObject({ overTarget: true, note: '已經壓到最低，仍超過 10 MB' });
  });

  it('brings the sound to a fixed loudness, whether or not the picture is compressed', async () => {
    transcodeWithSound.mockImplementation(async (request: TranscodeRequest, _sound: unknown, convert: (request: TranscodeRequest) => unknown) => convert({ ...request, keepAudio: false }));
    const level: BatchSettings = { ...settings, loudness: -16 };
    await processBatchVideo(video('a.mp4', 50), info, level, job);
    expect(transcodeWithSound.mock.lastCall![1]).toEqual({ originalVolume: 1, loudness: -16, denoise: null, music: null });
    expect(await processBatchVideo(video('a.mp4', 9), info, { ...level, compression: 'size' }, job)).toMatchObject({ note: '原檔就在 10 MB 以內，畫質不變' });
    expect(transcodeWithSound).toHaveBeenCalledTimes(2);
    await processBatchVideo(video('a.mp4', 50), { ...info, hasAudio: false }, level, job);
    expect(transcodeWithSound).toHaveBeenCalledTimes(2);
    await processBatchVideo(video('a.mp4', 5), info, { ...level, kind: 'audio' }, job);
    expect(runExtractAudio.mock.lastCall![0].volume).toBe(-16);
    expect(settingsKey({ ...level, keepAudio: false })).toBe(settingsKey({ ...settings, keepAudio: false }));
    expect(settingsKey(level)).not.toBe(settingsKey(settings));

    const quiet: BatchSettings = { ...settings, denoise: 'light' };
    await processBatchVideo(video('a.mp4', 50), info, quiet, job);
    expect(transcodeWithSound.mock.lastCall![1]).toEqual({ originalVolume: 1, loudness: null, denoise: 'light', music: null });
    await processBatchVideo(video('a.mp4', 5), info, { ...quiet, kind: 'audio' }, job);
    expect(runExtractAudio.mock.lastCall![0].denoise).toBe('light');
    expect(settingsKey(quiet)).not.toBe(settingsKey(settings));
  });

  it('takes out the sound', async () => {
    await processBatchVideo(video('a.mp4', 5), info, { ...settings, kind: 'audio' }, job);
    expect(runExtractAudio).toHaveBeenCalledWith(expect.objectContaining({ baseName: 'a', formatId: 'm4a', bitrate: 128_000, trimEndSec: 60 }));
    expect(transcodeVideo).not.toHaveBeenCalled();
  });
});

it('estimates the time left once there is something to go by', () => {
  expect(describeRemaining(3000, 0.5)).toBe('');
  expect(describeRemaining(60_000, 0.01)).toBe('');
  expect(describeRemaining(30_000, 0.5)).toBe('，剩不到 1 分鐘');
  expect(describeRemaining(60_000, 0.25)).toBe('，約剩 3 分鐘');
  expect(describeRemaining(600_000, 0.1)).toBe('，約剩 1 小時 30 分鐘');
});
