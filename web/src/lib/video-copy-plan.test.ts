import { describe, expect, it } from 'vitest';
import { AudioSplicer, describeCopyProblem, startsIndependently, type CopyClip, type CopySpec } from './video-copy-plan';
import type { VideoInfo } from './video-problem';

const clip = (info: Partial<VideoInfo> = {}, copy: Partial<CopySpec> | null = {}): CopyClip => ({
  info: { codec: 'avc', decodable: true, hasAudio: true, audioDecodable: true, width: 1920, height: 1080, durationSec: 10, ...info },
  trim: null,
  copy: copy && { extension: 'mp4', video: 'V', audio: 'A', ...copy },
});
const silent = clip({ hasAudio: false, audioDecodable: false }, { audio: null });

describe('describeCopyProblem', () => {
  it('allows videos whose picture and sound settings are all the same', () => {
    expect(describeCopyProblem([clip(), clip({ durationSec: 3 }), clip()], true)).toBeNull();
    expect(describeCopyProblem([silent, silent], true)).toBeNull();
    expect(describeCopyProblem([], true)).toBeNull();
  });

  it.each([
    [{ ...clip(), trim: { startSec: 0, endSec: 5 } }, '第 2 部剪過頭尾，要重新壓縮'],
    [clip({ width: 1080, height: 1920 }), '第 2 部的尺寸和第 1 部不同，要重新壓縮'],
    [clip({}, null), '第 2 部的影像不能直接接合，要重新壓縮'],
    [clip({}, { video: 'W' }), '第 2 部的影像規格和第 1 部不同，要重新壓縮'],
    [clip({}, { extension: 'webm' }), '第 2 部的影像規格和第 1 部不同，要重新壓縮'],
    [silent, '第 2 部沒有聲音，要重新壓縮'],
    [clip({}, { audio: null }), '第 2 部的聲音不能直接接合，要重新壓縮'],
    [clip({}, { audio: 'B' }), '第 2 部的聲音規格和第 1 部不同，要重新壓縮'],
  ])('names the video that does not fit (%#)', (other, problem) => {
    expect(describeCopyProblem([clip(), other], true)).toBe(problem);
  });

  it('reports the first video when it is the one that cannot be joined', () => {
    expect(describeCopyProblem([clip({}, null), clip()], true)).toBe('第 1 部的影像不能直接接合，要重新壓縮');
    expect(describeCopyProblem([silent, clip()], true)).toBe('第 2 部有聲音，第 1 部沒有，要重新壓縮');
  });

  it('ignores the sound when it is not kept', () => {
    expect(describeCopyProblem([clip(), silent, clip({}, { audio: 'B' })], false)).toBeNull();
  });
});

describe('startsIndependently', () => {
  const avc = new Uint8Array([1, 100, 0, 31, 0xff]);
  const hevc = Object.assign(new Uint8Array(23), { 21: 0xff });
  const units = (...headers: number[]) => new Uint8Array(headers.flatMap((header) => [0, 0, 0, 2, header, 0]));

  it('looks past the settings to the first picture', () => {
    expect(startsIndependently('avc', avc, units(0x09, 0x06, 0x65))).toBe(true);
    expect(startsIndependently('hevc', hevc, units(32 << 1, 33 << 1, 19 << 1))).toBe(true);
    expect(startsIndependently('hevc', hevc, units(20 << 1))).toBe(true);
  });

  it('refuses pictures that only work after what came before them', () => {
    expect(startsIndependently('avc', avc, units(0x06, 0x41, 0x65))).toBe(false);
    expect(startsIndependently('hevc', hevc, units(21 << 1))).toBe(false);
    expect(startsIndependently('avc', avc, new Uint8Array())).toBe(false);
  });

  it('follows the length size in the settings', () => {
    expect(startsIndependently('avc', new Uint8Array([1, 100, 0, 31, 0xfd]), new Uint8Array([0, 2, 0x06, 0, 0, 2, 0x65, 0]))).toBe(true);
  });
});

describe('AudioSplicer', () => {
  /** 每段 1 秒，回傳放的時間。 */
  const place = (splicer: AudioSplicer, times: number[], lastDuration = 1) => {
    splicer.begin();
    return times.map((time, index) => splicer.place(time, index === times.length - 1 ? lastDuration : 1));
  };

  it('puts each video right after the previous one, and keeps its own spacing', () => {
    const splicer = new AudioSplicer();
    expect(place(splicer, [0, 1, 2])).toEqual([0, 1, 2]);
    expect(place(splicer, [3.25, 4.25])).toEqual([3, 4]);
    expect(place(splicer, [4.75, 5.75])).toEqual([5, 6]);
  });

  it('drops what overlaps too much, such as the lead-in before the start', () => {
    const splicer = new AudioSplicer();
    expect(place(splicer, [-1, 0, 1])).toEqual([null, 0, 1]);
    expect(place(splicer, [1.25, 2.25])).toEqual([null, 2]);
  });

  it('keeps a real gap', () => {
    const splicer = new AudioSplicer();
    place(splicer, [0]);
    expect(place(splicer, [2, 3])).toEqual([2, 3]);
  });

  it('counts the last piece in full, so the sound never falls behind however many videos there are', () => {
    const splicer = new AudioSplicer();
    let end = 0;
    for (let start = 0; start < 300; start += 2.5) {
      const placed = place(splicer, [start, start + 1, start + 2], 0.5).filter((time) => time !== null);
      expect(placed[0]).toBeGreaterThanOrEqual(end);
      expect(Math.abs(placed[0]! - start)).toBeLessThanOrEqual(1);
      end = placed.at(-1)! + 1;
    }
  });
});
