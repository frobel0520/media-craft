import { expect, it } from 'vitest';
import { bandFilter, EQ_BANDS, Equalizer, FLAT, isFlat, toneGains, toneName, TONES, type Tone } from './equalizer';

const RATE = 48_000;
const db = (ratio: number) => 20 * Math.log10(ratio);

/** 這個頻率經過濾波器後變成幾 dB。 */
function response(band: number, gain: number, hz: number): number {
  const [b0, b1, b2, a1, a2] = bandFilter(band, gain, RATE);
  const turn = (2 * Math.PI * hz) / RATE;
  const size = (x: number, y: number, z: number) => Math.hypot(x + y * Math.cos(turn) + z * Math.cos(2 * turn), y * Math.sin(turn) + z * Math.sin(2 * turn));
  return db(size(b0, b1, b2) / size(1, a1, a2));
}

const sine = (hz: number, size: number, seconds = 1) => Float32Array.from({ length: RATE * seconds }, (_, at) => size * Math.sin((2 * Math.PI * hz * at) / RATE));
const asBuffer = (planes: Float32Array[]) => ({
  length: planes[0]!.length, duration: planes[0]!.length / RATE, sampleRate: RATE, numberOfChannels: planes.length, getChannelData: (channel: number) => planes[channel]!,
}) as unknown as AudioBuffer;
const loudness = (plane: Float32Array) => Math.sqrt(plane.reduce((sum, value) => sum + value * value, 0) / plane.length);
const peakOf = (plane: Float32Array) => plane.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0);

function run(planes: Float32Array[], tone: Tone, piece = 24_000, gain = toneGains(asBuffer(planes), 0, planes[0]!.length)(tone)) {
  const equalizer = new Equalizer(tone, gain, RATE, planes.length);
  const parts: Float32Array[][] = [];
  for (let from = 0; from < planes[0]!.length; from += piece) parts.push(equalizer.push(planes.map((plane) => plane.subarray(from, from + piece))));
  parts.push(equalizer.finish());
  return planes.map((_, channel) => Float32Array.from(parts.flatMap((part) => Array.from(part[channel]!))));
}

it.each([12, 6, -9])('turns each band by %i dB and leaves the rest alone', (gain) => {
  expect(response(0, gain, 1)).toBeCloseTo(gain, 2);
  expect(response(0, gain, EQ_BANDS[0].hz)).toBeCloseTo(gain / 2, 2);
  expect(response(0, gain, 5000)).toBeCloseTo(0, 1);
  for (const band of [1, 2, 3]) {
    expect(response(band, gain, EQ_BANDS[band]!.hz)).toBeCloseTo(gain, 5);
    expect(response(band, gain, 1)).toBeCloseTo(0, 2);
    expect(response(band, gain, RATE / 2)).toBeCloseTo(0, 5);
  }
  expect(response(4, gain, RATE / 2)).toBeCloseTo(gain, 5);
  expect(response(4, gain, EQ_BANDS[4].hz)).toBeCloseTo(gain / 2, 5);
  expect(response(4, gain, 200)).toBeCloseTo(0, 1);
});

it('gives the same sound however it is cut into pieces, on every channel', () => {
  const planes = [sine(60, 0.2), sine(3500, 0.1)];
  const whole = run(planes, [6, 0, 0, -6, 0], RATE);
  const pieces = run(planes, [6, 0, 0, -6, 0], 777);
  expect(whole.map((plane) => plane.length)).toEqual([RATE, RATE]);
  for (const channel of [0, 1]) expect(peakOf(whole[channel]!.map((value, at) => value - pieces[channel]![at]!))).toBeLessThan(1e-6);
  // 60 Hz 在低音那一段裡，略低於 6 dB。
  expect(db(loudness(whole[0]!) / loudness(planes[0]!))).toBeCloseTo(response(0, 6, 60) + response(3, -6, 60), 1);
  expect(db(loudness(whole[1]!) / loudness(planes[1]!))).toBeCloseTo(-6, 1);
});

it('turns everything down instead of distorting', () => {
  const loud = [sine(40, 0.95)];
  const [bass] = run(loud, [12, 0, 0, 0, 0]);
  expect(peakOf(bass!)).toBeLessThan(0.99);
  expect(peakOf(bass!)).toBeGreaterThan(0.9);
  // 音量不夠大時不必調小。
  expect(toneGains(asBuffer([sine(40, 0.1)]), 0, RATE)([12, 0, 0, 0, 0])).toBe(1);
  expect(toneGains(asBuffer(loud), 0, RATE)(FLAT)).toBe(1);
  expect(toneGains(asBuffer(loud), 0, RATE)([-6, 0, 0, 0, 0])).toBe(1);
});

it('holds down a loud moment the quick look missed', () => {
  // 大部分是高音，只有一小段是比較小聲的低音。
  const seconds = 12;
  const mixed = sine(5000, 0.7, seconds);
  mixed.set(sine(40, 0.6), RATE * 6);
  const gain = toneGains(asBuffer([mixed]), 0, mixed.length)([12, 0, 0, 0, 0]);
  expect(gain).toBe(1);
  const [plane] = run([mixed], [12, 0, 0, 0, 0], 24_000, gain);
  expect(plane).toHaveLength(mixed.length);
  expect(peakOf(plane!)).toBeLessThanOrEqual(0.981);
});

it('names the ready-made choices', () => {
  expect(new Set(TONES.map(({ tone }) => tone.join())).size).toBe(TONES.length);
  expect(isFlat([0, 0, 0, 0, 0])).toBe(true);
  expect(toneName([6, 2, 0, 0, 0])?.label).toBe('低音加強');
  expect(toneName([6, 2, 0, 0, 1])).toBeUndefined();
});
