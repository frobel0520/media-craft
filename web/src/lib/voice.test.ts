import { describe, expect, it } from 'vitest';
import { SAME_VOICE, soundChanger, voiceName, VOICES, type SoundChange, type Voice } from './voice';

const RATE = 16_000;
/** 像說話的聲音：固定的音高，經過兩個共鳴。 */
function vowel(pitch: number, throats: readonly number[], seconds = 1): Float32Array {
  const length = Math.round(RATE * seconds);
  const sound = new Float32Array(length);
  for (let part = 1; part * pitch < RATE / 2; part++) {
    const hz = part * pitch;
    const gain = throats.reduce((sum, center) => sum + 1 / (1 + ((hz - center) / 120) ** 2), 0);
    for (let at = 0; at < length; at++) sound[at]! += 0.12 * gain * Math.sin((2 * Math.PI * hz * at) / RATE + part * 1.7);
  }
  return sound;
}

function change(planes: Float32Array[], change: Partial<SoundChange>, chunk = 4000): number[][] {
  const changer = soundChanger({ speed: 1, semitones: 0, ...change }, RATE, planes.length);
  const out: number[][] = planes.map(() => []);
  const keep = (pieces: Float32Array[]) => pieces.forEach((piece, channel) => { for (const value of piece) out[channel]!.push(value); });
  for (let at = 0; at < planes[0]!.length; at += chunk) keep(changer.push(planes.map((plane) => plane.subarray(at, at + chunk))));
  keep(changer.finish());
  return out;
}

const level = (sound: ArrayLike<number>, hz: number) => {
  let [re, im, sum] = [0, 0, 0];
  const [from, to] = [RATE / 5, sound.length - RATE / 5];
  for (let at = from; at < to; at++) {
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * (at - from)) / (to - from));
    re += window * sound[at]! * Math.cos((2 * Math.PI * hz * at) / RATE);
    im += window * sound[at]! * Math.sin((2 * Math.PI * hz * at) / RATE);
    sum += window;
  }
  return (2 * Math.hypot(re, im)) / sum;
};
/** 自相關最高的間隔就是音高；兩倍的間隔一樣像，所以挑第一個夠高的。 */
function pitchOf(sound: ArrayLike<number>): number {
  const from = RATE / 4;
  const shortest = Math.round(RATE / 500);
  const scores = Array.from({ length: RATE / 50 - shortest }, (_, index) => {
    let [score, one, other] = [0, 0, 0];
    for (let at = from; at < from + 6000; at++) {
      const later = sound[at + shortest + index]!;
      score += sound[at]! * later;
      one += sound[at]! ** 2;
      other += later ** 2;
    }
    return score / Math.sqrt(one * other);
  });
  const best = Math.max(...scores);
  return RATE / (shortest + scores.findIndex((score, index) => score > best * 0.9 && score >= (scores[index + 1] ?? 0)));
}
/** 音高的各倍數裡最大聲的那個就在共鳴附近；看左右兩個有多大聲，推算真正的位置。 */
function throatOf(sound: ArrayLike<number>, pitch: number): number {
  const levels = Array.from({ length: Math.floor(1500 / pitch) + 2 }, (_, part) => (part ? Math.log(level(sound, part * pitch)) : -99));
  const top = levels.indexOf(Math.max(...levels.slice(2, -1)));
  const [before, peak, after] = [levels[top - 1]!, levels[top]!, levels[top + 1]!];
  return (top + (before - after) / (2 * (before - 2 * peak + after))) * pitch;
}
const loudness = (sound: ArrayLike<number>) => Math.sqrt(Array.from(sound).slice(RATE / 5, -RATE / 5).reduce((sum, value) => sum + value ** 2, 0) / sound.length);

describe('changing a voice', () => {
  const talk = vowel(125, [700, 2300]);

  it('moves the pitch and the size of the throat separately', () => {
    const plain = (pitch: number, throat: number): Voice => ({ style: 'plain', pitch, throat });
    const [higher] = change([talk], { voice: plain(7, 0) });
    expect(higher!.length).toBe(talk.length);
    expect(pitchOf(higher!)).toBeCloseTo(125 * 2 ** (7 / 12), -1);
    // 音高變成 1.5 倍，共鳴還在原本的地方。
    const at = throatOf(talk, 125);
    const throat = (sound: number[], pitch = 125) => throatOf(sound, pitch) / at;
    /** 只能從音高的倍數推算，所以容許差一成。 */
    const near = (value: number, wanted: number) => expect(Math.abs(value / wanted - 1)).toBeLessThan(0.12);
    near(throat(higher!, 187.3), 1);
    const [thin] = change([talk], { voice: plain(0, 4) });
    expect(pitchOf(thin!)).toBeCloseTo(125, 0);
    near(throat(thin!), 2 ** (4 / 12));
    const [thick] = change([talk], { voice: plain(0, -4) });
    near(throat(thick!), 2 ** (-4 / 12));
    for (const sound of [higher!, thin!, thick!]) expect(loudness(sound) / loudness(talk)).toBeCloseTo(1, 0);
  });

  it('changes the speed and the voice together', () => {
    const long = vowel(125, [700, 2300], 2);
    const [sound] = change([long], { speed: 2, semitones: 2, voice: { style: 'plain', pitch: 5, throat: 2 } });
    expect(sound!.length).toBe(long.length / 2);
    expect(pitchOf(sound!)).toBeCloseTo(125 * 2 ** (7 / 12), -1);
  });

  it('gives a robot one flat pitch, whatever was said, and keeps each side as loud as it was', () => {
    const { voice } = VOICES.find(({ id }) => id === 'robot')!;
    const quiet = talk.map((value) => value / 4);
    const [left, right] = change([talk, quiet], { voice });
    const [other] = change([vowel(210, [700, 2300])], { voice });
    expect(pitchOf(left!)).toBeCloseTo(pitchOf(other!), 5);
    expect(pitchOf(left!)).toBeGreaterThan(80);
    expect(pitchOf(left!)).toBeLessThan(130);
    expect(loudness(right!) / loudness(left!)).toBeCloseTo(0.25, 1);
    expect(loudness(left!) / loudness(talk)).toBeCloseTo(1, 0);
  });

  it('keeps only the middle of the sound for a phone, equally rough for loud and quiet recordings', () => {
    const { voice } = VOICES.find(({ id }) => id === 'phone')!;
    const mixed = Float32Array.from({ length: RATE }, (_, at) => 0.2 * [100, 1000, 6000].reduce((sum, hz) => sum + Math.sin((2 * Math.PI * hz * at) / RATE), 0));
    const [sound] = change([mixed], { voice });
    expect(level(sound!, 1000)).toBeGreaterThan(0.1);
    expect(level(sound!, 100)).toBeLessThan(0.01);
    expect(level(sound!, 6000)).toBeLessThan(0.02);
    const [soft] = change([mixed.map((value) => value / 10)], { voice });
    expect(level(soft!, 1000) * 10).toBeCloseTo(level(sound!, 1000), 2);
  });

  it('does not depend on how the sound is cut into pieces, stays silent for silence and never goes over the top', () => {
    const loud = talk.map((value) => value * 3);
    for (const { voice } of VOICES) {
      const [whole] = change([loud], { voice }, loud.length);
      const [pieces] = change([loud], { voice }, 777);
      expect(pieces!.length).toBe(whole!.length);
      expect(Math.max(...pieces!.map((value, at) => Math.abs(value - whole![at]!)))).toBeLessThan(voice === SAME_VOICE ? 1e-9 : 0.02);
      expect(change([new Float32Array(RATE / 2)], { voice })[0]!.every((value) => Math.abs(value) < 1e-6)).toBe(true);
      if (voice !== SAME_VOICE) expect(Math.max(...whole!.map(Math.abs))).toBeLessThanOrEqual(1);
    }
  });

  it('knows which one was picked', () => {
    expect(voiceName({ style: 'plain', pitch: 0, throat: 0 })?.id).toBe('same');
    expect(voiceName({ style: 'plain', pitch: 1, throat: 0 })).toBeUndefined();
  });
});
