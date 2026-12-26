import { describe, expect, it } from 'vitest';
import { AUDIO_VIDEO_FPS, audioVideoName, BAR_COUNT, BarMeter, pickSound, planLoop, readableOn, wrapText } from './audio-video-plan';

const RATE = 44_100;
const tone = (hz: number, sec: number, gain = 0.5) => Float32Array.from({ length: Math.round(sec * RATE) }, (_, at) => gain * Math.sin((2 * Math.PI * hz * at) / RATE));
const quiet = (sec: number) => new Float32Array(Math.round(sec * RATE));
const join = (...parts: Float32Array[]) => {
  const all = new Float32Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
};
function meter(sound: Float32Array, chunk = sound.length) {
  const bars = new BarMeter(RATE);
  for (let at = 0; at < sound.length; at += chunk) bars.push([sound.subarray(at, at + chunk)]);
  const { levels, frames } = bars.finish();
  const row = (sec: number) => Array.from(levels.subarray(Math.round(sec * AUDIO_VIDEO_FPS) * BAR_COUNT, (Math.round(sec * AUDIO_VIDEO_FPS) + 1) * BAR_COUNT));
  return { levels, frames, row, loudest: (sec: number) => row(sec).indexOf(Math.max(...row(sec))) };
}

describe('BarMeter', () => {
  it('has one row for every frame of the video', () => {
    expect(meter(tone(440, 3)).frames).toBeGreaterThanOrEqual(3 * AUDIO_VIDEO_FPS);
  });

  it('raises the left bars for low notes and the right bars for high notes, at the right moment', () => {
    const { loudest, row } = meter(join(tone(100, 1), tone(1000, 1), tone(6000, 1), quiet(1)));
    expect(loudest(0.5)).toBeLessThan(10);
    expect(loudest(1.5)).toBeGreaterThan(loudest(0.5) + 10);
    expect(loudest(2.5)).toBeGreaterThan(loudest(1.5) + 10);
    expect(Math.max(...row(3.9))).toBeLessThan(10);
  });

  it('does not show neighbouring low bars at the same height', () => {
    const low = meter(tone(100, 1)).row(0.5).slice(0, 16);
    expect(new Set(low).size).toBeGreaterThan(12);
  });

  it('starts moving with the sound, not before it', () => {
    const { row } = meter(join(quiet(1), tone(500, 1)));
    expect(Math.max(...row(0.9))).toBe(0);
    expect(Math.max(...row(1.1))).toBeGreaterThan(200);
  });

  it('gives the same bars however the sound is cut up', () => {
    const sound = join(tone(200, 0.7), tone(3000, 0.6, 0.1));
    expect(meter(sound, 1000).levels).toEqual(meter(sound).levels);
  });

  it('uses the full height for quiet recordings, but keeps silence flat', () => {
    expect(Math.max(...meter(tone(500, 1, 0.02)).row(0.5))).toBeGreaterThan(240);
    expect(Math.max(...meter(quiet(1)).levels)).toBe(0);
  });
});

describe('planLoop', () => {
  /** 每格的內容、順序與時間都要對。 */
  const shownFrames = (shown: number[], frames: number) => {
    const steps = planLoop(shown, frames)!;
    const covered = steps.flatMap(({ frame, hold }) => Array.from({ length: hold }, (_, more) => frame + more)).sort((a, b) => a - b);
    return { steps, covered };
  };
  const all = (frames: number) => Array.from({ length: frames }, (_, at) => at);

  it.each([1, 4, 5, 9, 10, 23])('covers all %i frames once when frames are in order', (frames) => {
    const { steps, covered } = shownFrames([0, 1, 2, 3, 4], frames);
    expect(covered).toEqual(all(frames));
    expect(steps.every(({ hold }) => hold === 1)).toBe(true);
    expect(steps.filter(({ packet }) => packet === 0)).toHaveLength(Math.ceil(frames / 5));
  });

  // 編碼器會把後面的影格先放進檔案，前面的影格要參考它。
  it.each([1, 2, 5, 6, 7, 9, 13, 14, 18, 27])('never cuts between frames that need each other, for %i frames', (frames) => {
    const shown = [0, 4, 2, 1, 3, 8, 6, 5, 7];
    const { steps, covered } = shownFrames(shown, frames);
    expect(covered).toEqual(all(frames));
    const tail = steps.slice(Math.floor(frames / 9) * 9).map(({ packet }) => packet);
    expect([0, 1, 5, 9]).toContain(tail.length);
  });

  it('refuses frames that are missing, repeated or do not start with the first', () => {
    expect(planLoop([1, 0, 2], 9)).toBeNull();
    expect(planLoop([0, 2, 3], 9)).toBeNull();
    expect(planLoop([0, 1, 1, 3], 9)).toBeNull();
    expect(planLoop([], 9)).toBeNull();
  });
});

describe('wrapText', () => {
  const measure = (line: string) => Array.from(line).reduce((sum, each) => sum + (each > '\u2e80' ? 2 : 1), 0);

  it('breaks Chinese anywhere and English between words', () => {
    expect(wrapText('海邊的下午聽浪花', 8, measure)).toEqual(['海邊的下', '午聽浪花']);
    expect(wrapText('sea side afternoon', 9, measure)).toEqual(['sea side', 'afternoon']);
    expect(wrapText('第 12 集 podcast 開始', 10, measure)).toEqual(['第 12 集', 'podcast 開', '始']);
  });

  it('keeps punctuation with its word', () => {
    expect(wrapText('海邊的下午，聽「浪花」說話。', 10, measure)).toEqual(['海邊的下', '午，聽「浪', '花」說話。']);
    expect(wrapText('天氣（晴）很好', 6, measure)).toEqual(['天氣', '（晴）', '很好']);
    expect(wrapText('……！？', 20, measure)).toEqual(['……！？']);
    expect(wrapText('第 12 集：Hello, world!', 40, measure)).toEqual(['第 12 集：Hello, world!']);
  });

  it('keeps the lines the user typed and drops empty ones', () => {
    expect(wrapText('歌名\n\n  演出者  ', 20, measure)).toEqual(['歌名', '演出者']);
    expect(wrapText(' \n ', 20, measure)).toEqual([]);
  });

  it('splits a word that is wider than the line', () => {
    expect(wrapText('abcdefghij k', 4, measure)).toEqual(['abcd', 'efgh', 'ij k']);
  });
});

it('picks a text colour that can be read on the background', () => {
  expect(['#ffffff', '#ffe066', '#1f2937', '#0000ff'].map(readableOn)).toEqual(['#111111', '#111111', '#ffffff', '#ffffff']);
});

it('copies sound that already fits and only converts when it has to', () => {
  const everything = () => true;
  const nothing = () => false;
  expect(pickSound('aac', 'mp4', nothing)).toEqual({ copy: true, codec: 'aac' });
  expect(pickSound('mp3', 'mp4', everything)).toEqual({ copy: false, codec: 'aac' });
  expect(pickSound('mp3', 'mp4', nothing)).toEqual({ copy: true, codec: 'mp3' });
  expect(pickSound('flac', 'mp4', (codec) => codec === 'opus')).toEqual({ copy: false, codec: 'opus' });
  expect(pickSound('flac', 'mp4', nothing)).toEqual({ copy: false, codec: 'mp3' });
  expect(pickSound('opus', 'webm', nothing)).toEqual({ copy: true, codec: 'opus' });
  expect(pickSound('mp3', 'webm', everything)).toEqual({ copy: false, codec: 'opus' });
  expect(pickSound('mp3', 'webm', nothing)).toBeNull();
});

it('names the video after the sound', () => {
  expect(audioVideoName('第 12 集.final.mp3', 'mp4')).toBe('第 12 集.final.mp4');
  expect(audioVideoName('.mp3', 'webm')).toBe('audio.webm');
});
