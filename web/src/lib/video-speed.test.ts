import { AudioSample, VideoSample } from 'mediabunny';
import { describe, expect, it } from 'vitest';
import { Timeline } from './cuts';
import { pacedFps, paceFrames, paceSound, retimedFps, retimeFrames, stretchAudio } from './video-speed';

/** 走完一段固定影格率的影片，回傳留下來的 [來源第幾格, 出現的時間, 長度]。 */
function run(fps: number, speed: number, limit: number, frames = 12, roundToMs = false) {
  const retime = retimeFrames(speed, fps, limit);
  const time = (index: number) => (roundToMs ? Math.round((index / fps) * 1000) / 1000 : index / fps);
  return Array.from({ length: frames }, (_, index) => {
    const sample = new VideoSample(new Uint8Array(4), { format: 'RGBA', codedWidth: 1, codedHeight: 1, timestamp: time(index), duration: 1 / fps });
    return retime(sample).map(({ timestamp, duration }) => [index, timestamp, duration] as const);
  }).flat();
}
const sources = (result: ReturnType<typeof run>) => result.map(([index]) => index);

describe('retimeFrames', () => {
  it('keeps every frame while the result stays under the limit', () => {
    const result = run(25, 2, 60);
    expect(sources(result)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(result[3]![1]).toBeCloseTo(3 / 50);
    expect(result[3]![2]).toBeCloseTo(1 / 50);
    // 29.97 加快一倍是 59.94，不算超過 60。
    expect(run(30_000 / 1001, 2, 60)).toHaveLength(12);
  });

  it('drops frames evenly above the limit, even when times are rounded to milliseconds', () => {
    for (const rounded of [false, true]) {
      expect(sources(run(60, 2, 60, 12, rounded))).toEqual([0, 2, 4, 6, 8, 10]);
      expect(sources(run(30, 2, 30, 12, rounded))).toEqual([0, 2, 4, 6, 8, 10]);
      expect(sources(run(30, 2, 15, 12, rounded))).toEqual([0, 4, 8]);
    }
  });

  it('shows each frame twice at half speed, without leaving a gap or going over the limit', () => {
    const result = run(30, 0.5, 60, 3);
    expect(sources(result)).toEqual([0, 0, 1, 1, 2, 2]);
    result.forEach(([, timestamp, duration], index) => {
      expect(timestamp).toBeCloseTo(index / 30);
      expect(duration).toBeCloseTo(1 / 30);
    });
    expect(sources(run(60, 0.5, 30, 3))).toEqual([0, 1, 2]);
    expect(sources(run(30, 0.75, 60, 3))).toEqual([0, 1, 2]);
  });
});

it('knows how many frames per second come out', () => {
  for (const [fps, speed, limit] of [[25, 2, 60], [60, 2, 60], [30, 2, 30], [30, 0.5, 60], [60, 0.5, 30], [30, 0.75, 60]] as const) {
    const frames = 120;
    const made = run(fps, speed, limit, frames).length / (frames / fps / speed);
    expect(retimedFps(speed, fps, limit)).toBeCloseTo(made);
  }
});

describe('stretchAudio', () => {
  const RATE = 48_000;
  const block = (start: number, frames = 1024, channels = 2) => new AudioSample({
    data: Float32Array.from({ length: frames * channels }, (_, i) => 0.3 * Math.sin((start * RATE + (i % frames)) * 0.05)),
    format: 'f32-planar', numberOfChannels: channels, sampleRate: RATE, timestamp: start,
  });
  const range = (pieces: AudioSample[]) => ({
    start: pieces[0]!.timestamp,
    end: pieces.at(-1)!.timestamp + pieces.at(-1)!.duration,
    frames: pieces.reduce((sum, piece) => sum + piece.numberOfFrames, 0),
  });
  const blocks = (from: number, count: number) => Array.from({ length: count }, (_, i) => block(from + (i * 1024) / RATE));

  it('fills the whole output and keeps both channels', () => {
    const pieces = blocks(0, 100).flatMap(stretchAudio(2, 102_400 / RATE));
    expect(range(pieces)).toMatchObject({ start: 0, frames: 51_200 });
    expect(pieces.every((piece) => piece.numberOfChannels === 2 && piece.sampleRate === RATE)).toBe(true);
    for (let i = 1; i < pieces.length; i++) {
      expect(pieces[i]!.timestamp).toBeCloseTo(pieces[i - 1]!.timestamp + pieces[i - 1]!.duration, 6);
    }
  });

  it('starts late when the sound starts late', () => {
    const { start, end } = range(blocks(0.7, 50).flatMap(stretchAudio(0.5, 0.7 + 51_200 / RATE)));
    expect(start).toBeCloseTo(1.4);
    expect(end).toBeCloseTo((0.7 + 51_200 / RATE) * 2, 3);
  });

  it('lines up again after a gap instead of joining the two parts', () => {
    const end = 3 + 51_200 / RATE;
    const pieces = [...blocks(0, 50), ...blocks(3, 50)].flatMap(stretchAudio(2, end));
    const later = pieces.filter((piece) => piece.timestamp > 1);
    expect(later[0]!.timestamp).toBeCloseTo(1.5);
    // 空檔之前的聲音也要完整。
    expect(range(pieces.filter((piece) => piece.timestamp < 1)).frames).toBe(25_600);
    expect(range(pieces).end).toBeCloseTo(end / 2, 3);
  });

  it('keeps going when the recorded end was too early', () => {
    const pieces = blocks(0, 100).flatMap(stretchAudio(2, 1));
    const { end, frames } = range(pieces);
    expect(end).toBeGreaterThan(102_400 / RATE / 2 - 0.05);
    expect(end).toBeCloseTo(frames / RATE, 3);
  });
});

describe('parts with their own speed', () => {
  const RATE = 48_000;
  /** 1 秒原速、1 秒放慢一半、2 秒加快 4 倍。 */
  const timeline = new Timeline([{ startSec: 0, endSec: 1 }, { startSec: 1, endSec: 2, speed: 0.5 }, { startSec: 2, endSec: 4, speed: 4 }]);
  const tone = (seconds: number, frames = 1024) => Array.from({ length: Math.ceil((seconds * RATE) / frames) }, (_, index) => new AudioSample({
    data: Float32Array.from({ length: frames }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 440 * ((index * frames + i) / RATE))),
    format: 'f32-planar', numberOfChannels: 1, sampleRate: RATE, timestamp: (index * frames) / RATE,
  }));
  const join = (pieces: AudioSample[]) => pieces.reduce((all, piece) => {
    const at = Math.round(piece.timestamp * RATE);
    const plane = new Float32Array(piece.numberOfFrames);
    piece.copyTo(plane, { planeIndex: 0, format: 'f32-planar' });
    const joined = new Float32Array(Math.max(all.length, at + plane.length));
    joined.set(all);
    joined.set(plane, at);
    return joined;
  }, new Float32Array(0));

  it('slows and thins the frames of each part, without gaps or going back in time', () => {
    const pace = paceFrames(timeline, 30, 60);
    const frames = Array.from({ length: 120 }, (_, index) => pace(new VideoSample(new Uint8Array(4), {
      format: 'RGBA', codedWidth: 1, codedHeight: 1, timestamp: index / 30, duration: 1 / 30,
    }))).flat();
    const inside = (from: number, to: number) => frames.filter(({ timestamp }) => timestamp > from - 0.001 && timestamp < to - 0.001).length;
    // 放慢的 30 格各拆成兩格；加快的 60 格變成每秒 120 格，只留一半。
    expect([inside(0, 1), inside(1, 3), inside(3, 3.5)]).toEqual([30, 60, 30]);
    frames.slice(1).forEach(({ timestamp }, index) => expect(timestamp).toBeGreaterThan(frames[index]!.timestamp));
    expect(frames.at(-1)!.timestamp).toBeLessThan(3.5);
    expect(pacedFps(timeline, 30, 60)).toBeCloseTo(120 / 3.5);
  });

  it('gives each side of a speed change its own piece of a long frame', () => {
    const [before, after] = paceFrames(timeline, 1, 60)(new VideoSample(new Uint8Array(4), {
      format: 'RGBA', codedWidth: 1, codedHeight: 1, timestamp: 0.5, duration: 0.75,
    }));
    expect([before!.timestamp, before!.duration]).toEqual([0.5, 0.5]);
    expect(after!.timestamp).toBeCloseTo(1);
  });

  it('keeps the pitch and the length, joins without a click, and silences what is too fast to follow', () => {
    const sound = join(tone(4).flatMap(paceSound(timeline, 4)!));
    expect(sound.length / RATE).toBeCloseTo(3.5, 2);
    const crossings = (from: number, to: number) => {
      let count = 0;
      for (let i = Math.round(from * RATE) + 1; i < to * RATE; i++) if (sound[i - 1]! < 0 && sound[i]! >= 0) count++;
      return count / (to - from);
    };
    expect(crossings(0.1, 0.9)).toBeCloseTo(440, -1);
    expect(crossings(1.1, 2.9)).toBeCloseTo(440, -1);
    // 正弦波相鄰兩個取樣最多差 0.029；接合處有斷點時會大得多。
    let jump = 0;
    for (let i = 1; i < 2.98 * RATE; i++) jump = Math.max(jump, Math.abs(sound[i]! - sound[i - 1]!));
    expect(jump).toBeLessThan(0.04);
    expect(Math.max(...sound.subarray(3.03 * RATE, 3.45 * RATE).map(Math.abs))).toBeLessThan(0.001);
  });

  it('only cuts when no part has its own speed', () => {
    const pieces = tone(2).flatMap(paceSound(new Timeline([{ startSec: 0, endSec: 0.5 }, { startSec: 1, endSec: 2 }]), 2)!);
    expect(join(pieces).length).toBe(1.5 * RATE);
  });
});
