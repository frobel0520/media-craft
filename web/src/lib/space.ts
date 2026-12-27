import { Biquads, passFilter } from './biquad';
import { Fft } from './fft';
import type { SoundFilter } from './sound-filter';

/**
 * 回音與殘響。
 *
 * 回音是隔一段時間重複一次，一次比一次小聲。殘響是聲音在房間裡來回反射，多到分不出一次一次：
 * 用程式產生一段越來越小聲的雜音當作房間的反應，再和聲音做卷積。試聽用瀏覽器內建的 `ConvolverNode`，
 * 輸出時用這裡的，不必一次把整段放進記憶體。
 */
export type SpaceId = 'echo' | 'room' | 'bath' | 'hall' | 'church';
export interface Space {
  id: SpaceId;
  /** 回音是每次剩下幾成，殘響是和原本的聲音相比有多大聲；百分比。 */
  amount: number;
  /** 回音隔多久重複一次。 */
  gapSec: number;
}

interface Room {
  /** 幾秒後幾乎聽不到（小 60 dB）。 */
  decaySec: number;
  /** 第一次反射多久後回來。 */
  delaySec: number;
  /** 牆面多亮：一開始與最後各留下多高的頻率。 */
  bright: readonly [from: number, to: number];
}
const ROOMS: Record<Exclude<SpaceId, 'echo'>, Room> = {
  room: { decaySec: 0.45, delaySec: 0.004, bright: [7000, 2500] },
  bath: { decaySec: 1.1, delaySec: 0.006, bright: [12_000, 5000] },
  hall: { decaySec: 2.2, delaySec: 0.022, bright: [8000, 1800] },
  church: { decaySec: 4.5, delaySec: 0.035, bright: [6000, 1200] },
};

export const SPACES: ReadonlyArray<{ id: SpaceId; label: string; amount: number }> = [
  { id: 'echo', label: '山谷（回音）', amount: 40 },
  { id: 'room', label: '小房間', amount: 50 },
  { id: 'bath', label: '浴室', amount: 45 },
  { id: 'hall', label: '音樂廳', amount: 35 },
  { id: 'church', label: '教堂', amount: 40 },
];
export const ECHO_GAP_SEC = 0.35;
export const DEFAULT_ECHO: Space = { id: 'echo', amount: 40, gapSec: ECHO_GAP_SEC };
export const MIN_GAP_SEC = 0.1;
export const MAX_GAP_SEC = 1;
/** 回音每次最多剩下這麼多成，才會停下來。 */
const MOST_LEFT = 0.8;
export const maxAmount = (id: SpaceId) => (id === 'echo' ? MOST_LEFT * 100 : 100);

/** 小 60 dB 就聽不到了。 */
const SILENT = 1e-3;
const echoTimes = (amount: number) => (amount <= 0 ? 0 : Math.ceil(Math.log(SILENT) / Math.log(Math.min(MOST_LEFT, amount / 100))));

/** 聲音結束後還會響多久。 */
export const tailSeconds = ({ id, amount, gapSec }: Space): number => (
  amount <= 0 ? 0 : id === 'echo' ? echoTimes(amount) * gapSec : ROOMS[id].decaySec + ROOMS[id].delaySec
);

/** 每次都一樣的亂數，試聽與輸出才會相同。 */
function noise(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state ^ (state >>> 15), state | 1) + 0x6d2b79f5) | 0;
    const mixed = Math.imul(state ^ (state >>> 7), state | 61) ^ state;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 31 - 1;
  };
}

/** 房間的反應；左右用不同的雜音，聽起來才寬。總能量是 1。 */
export function roomResponse(id: Exclude<SpaceId, 'echo'>, sampleRate: number, channels: number): Float32Array<ArrayBuffer>[] {
  const { decaySec, delaySec, bright } = ROOMS[id];
  const delay = Math.round(delaySec * sampleRate);
  const length = delay + Math.round(decaySec * sampleRate);
  return Array.from({ length: channels }, (_, channel) => {
    const random = noise(0x1f3a + channel * 7919);
    const plane = new Float32Array(length);
    let low = 0;
    for (let at = delay; at < length; at++) {
      const share = (at - delay) / (length - delay);
      // 高音被牆面吸收得比較快，越後面越悶。
      const hz = bright[0] * (bright[1] / bright[0]) ** share;
      low += (1 - Math.exp((-2 * Math.PI * Math.min(hz, sampleRate / 2)) / sampleRate)) * (random() - low);
      // 最後一小段再收乾淨，才不會突然斷掉。
      plane[at] = low * SILENT ** share * Math.min(1, (1 - share) * 10);
    }
    // 太低的聲音會糊成一團。
    const cut = passFilter('highpass', 150, sampleRate);
    const [clean] = new Biquads([cut], 1).run([plane]);
    const power = clean!.reduce((sum, value) => sum + value * value, 0);
    return clean!.map((value) => value / Math.sqrt(power));
  });
}

interface Spectrum {
  re: Float64Array;
  im: Float64Array;
}

/** 一次算多長；太長會卡住畫面，太短要算很多次。 */
const BLOCK_SEC = 0.35;

/** 卷積：把房間的反應切成一樣長的小段，各自先轉成頻率，累加後再轉回來。 */
class Reverb implements SoundFilter {
  private readonly block: number;
  private readonly fft: Fft;
  /** 每一小段反應的（左＋右）／2 與（左−右）／2，兩個聲道才能一起算。 */
  private readonly parts: Array<{ sum: Spectrum; gap: Spectrum | null }>;
  /** 最近幾段聲音的頻率，新的在前。 */
  private readonly past: Spectrum[][];
  private readonly rest: Float64Array[];
  private waiting: Float32Array[];
  private received = 0;
  private emitted = 0;

  constructor(private readonly response: readonly Float32Array[], private readonly wet: number, sampleRate: number, private readonly channels: number) {
    this.block = 2 ** Math.max(6, Math.round(Math.log2(sampleRate * BLOCK_SEC)));
    this.fft = new Fft(this.block * 2);
    const [left, right = left] = response as [Float32Array, Float32Array?];
    this.parts = [];
    for (let from = 0; from < left.length; from += this.block) {
      const one = left.subarray(from, from + this.block);
      const other = right.subarray(from, from + this.block);
      this.parts.push({
        sum: this.transform(one.map((value, at) => (value + other[at]!) / 2)),
        gap: right === left ? null : this.transform(one.map((value, at) => (value - other[at]!) / 2)),
      });
    }
    this.past = Array.from({ length: Math.ceil(channels / 2) }, () => []);
    this.rest = Array.from({ length: channels }, () => new Float64Array(this.block));
    this.waiting = Array.from({ length: channels }, () => new Float32Array(0));
  }

  private transform(re: Float32Array, im?: Float32Array): Spectrum {
    const size = this.fft.size;
    const spectrum = { re: new Float64Array(size), im: new Float64Array(size) };
    spectrum.re.set(re);
    if (im) spectrum.im.set(im);
    this.fft.forward(spectrum.re, spectrum.im);
    return spectrum;
  }

  push(planes: readonly Float32Array[]): Float32Array[] {
    this.received += planes[0]!.length;
    return this.run(planes);
  }

  /** 聲音結束後，餘音還會再響一陣子。 */
  finish(): Float32Array[] {
    const total = this.received + this.response[0]!.length;
    const missing = total - this.emitted - this.waiting[0]!.length;
    const padded = missing + this.block;
    const silence = new Float32Array(padded);
    const planes = this.run(this.waiting.map(() => silence));
    const over = this.emitted - total;
    return planes.map((plane) => plane.subarray(0, plane.length - Math.max(0, over)));
  }

  private run(planes: readonly Float32Array[]): Float32Array[] {
    const { block, channels } = this;
    this.waiting = this.waiting.map((kept, channel) => {
      const joined = new Float32Array(kept.length + planes[channel]!.length);
      joined.set(kept);
      joined.set(planes[channel]!, kept.length);
      return joined;
    });
    const count = Math.floor(this.waiting[0]!.length / block);
    const output = Array.from({ length: channels }, () => new Float32Array(count * block));
    for (let turn = 0; turn < count; turn++) this.step(turn * block, output);
    this.waiting = this.waiting.map((plane) => plane.slice(count * block));
    this.emitted += count * block;
    return output;
  }

  private step(from: number, output: Float32Array[]): void {
    const { block, waiting, parts, past, rest, wet, fft } = this;
    const size = fft.size;
    past.forEach((spectra, pair) => {
      const [left, right] = [waiting[pair * 2]!, waiting[pair * 2 + 1]];
      spectra.unshift(this.transform(left.subarray(from, from + block), right?.subarray(from, from + block)));
      if (spectra.length > parts.length) spectra.pop();
      const re = new Float64Array(size);
      const im = new Float64Array(size);
      spectra.forEach(({ re: xRe, im: xIm }, index) => {
        const { sum, gap } = parts[index]!;
        const [aRe, aIm] = [sum.re, sum.im];
        if (!gap) {
          for (let bin = 0; bin < size; bin++) {
            re[bin]! += xRe[bin]! * aRe[bin]! - xIm[bin]! * aIm[bin]!;
            im[bin]! += xRe[bin]! * aIm[bin]! + xIm[bin]! * aRe[bin]!;
          }
          return;
        }
        // 左＝（X＋X 對稱的共軛）／2、右＝（X−X 對稱的共軛）／2j，代入後只要兩次乘法。
        const [bRe, bIm] = [gap.re, gap.im];
        for (let bin = 0; bin < size; bin++) {
          const mirror = (size - bin) & (size - 1);
          const [mRe, mIm] = [xRe[mirror]!, -xIm[mirror]!];
          re[bin]! += xRe[bin]! * aRe[bin]! - xIm[bin]! * aIm[bin]! + mRe * bRe[bin]! - mIm * bIm[bin]!;
          im[bin]! += xRe[bin]! * aIm[bin]! + xIm[bin]! * aRe[bin]! + mRe * bIm[bin]! + mIm * bRe[bin]!;
        }
      });
      fft.inverse(re, im);
      [re, im].forEach((samples, side) => {
        const channel = pair * 2 + side;
        const target = output[channel];
        const kept = rest[channel];
        if (!target || !kept) return;
        const dry = waiting[channel]!;
        for (let at = 0; at < block; at++) target[from + at] = dry[from + at]! + wet * (samples[at]! + kept[at]!);
        kept.set(samples.subarray(block));
      });
    });
  }
}

/** 隔一段時間重複一次，一次比一次小聲。 */
class Echo implements SoundFilter {
  private readonly lines: Float32Array[];
  private readonly share: number;
  private readonly tail: number;
  private at = 0;

  constructor({ amount, gapSec }: Space, sampleRate: number, private readonly channels: number) {
    this.share = Math.min(MOST_LEFT, amount / 100);
    const gap = Math.max(1, Math.round(gapSec * sampleRate));
    this.lines = Array.from({ length: channels }, () => new Float32Array(gap));
    this.tail = echoTimes(amount) * gap;
  }

  push(planes: readonly Float32Array[]): Float32Array[] {
    const { lines, share } = this;
    const gap = lines[0]!.length;
    const output = planes.map((plane, channel) => {
      const line = lines[channel]!;
      const result = new Float32Array(plane.length);
      let at = this.at;
      for (let index = 0; index < plane.length; index++) {
        const value = plane[index]! + line[at]! * share;
        result[index] = line[at] = value;
        if (++at === gap) at = 0;
      }
      return result;
    });
    this.at = (this.at + planes[0]!.length) % gap;
    return output;
  }

  finish(): Float32Array[] {
    return this.push(Array.from({ length: this.channels }, () => new Float32Array(this.tail)));
  }
}

/** 加上回音或殘響。輸出會比輸入多出 `tailSeconds`；可能超過上限，要再壓低。 */
export const spaceFilter = (space: Space, sampleRate: number, channels: number): SoundFilter => (
  space.id === 'echo' ? new Echo(space, sampleRate, channels)
    : new Reverb(roomResponse(space.id, sampleRate, Math.min(2, channels)), space.amount / 100, sampleRate, channels)
);

const CEILING = 0.97;
/** 加上回音或殘響後會變大聲：先估計多少，把整段調小，瞬間超過的再壓低。`peak` 是原本最大的音量。 */
export function spaceGain({ id, amount }: Space, peak: number): number {
  const wet = amount / 100;
  const louder = Math.sqrt(id === 'echo' ? 1 / (1 - Math.min(MOST_LEFT, wet) ** 2) : 1 + wet ** 2);
  return peak * louder > 0 ? Math.min(1, Math.max(CEILING, peak) / (peak * louder)) : 1;
}

/** 試聽時的回音與殘響，播放中也能調整。 */
export class LiveSpace {
  readonly input: GainNode;
  /** 聲音結束後還會響多久。 */
  tailSec = 0;
  private readonly volume: GainNode;
  private wet: { id: SpaceId; amount: GainNode; delay?: DelayNode; stop: () => void } | null = null;

  constructor(private readonly context: AudioContext, private readonly channels: number, private readonly peak: number, space: Space | null) {
    this.input = context.createGain();
    this.volume = context.createGain();
    this.input.connect(this.volume).connect(context.destination);
    this.change(space);
  }

  change(space: Space | null): void {
    const { context, volume } = this;
    const smooth = (param: AudioParam, value: number) => param.setTargetAtTime(value, context.currentTime, 0.03);
    this.tailSec = space ? tailSeconds(space) : 0;
    if (this.wet && this.wet.id !== space?.id) {
      this.wet.stop();
      this.wet = null;
    }
    smooth(volume.gain, space ? spaceGain(space, this.peak) : 1);
    if (!space) return;
    this.wet ??= this.connect(space.id);
    smooth(this.wet.amount.gain, Math.min(space.id === 'echo' ? MOST_LEFT : 1, space.amount / 100));
    if (this.wet.delay) this.wet.delay.delayTime.setTargetAtTime(space.gapSec, context.currentTime, 0.03);
  }

  private connect(id: SpaceId): NonNullable<LiveSpace['wet']> {
    const { context, input, volume } = this;
    const amount = context.createGain();
    amount.gain.value = 0;
    if (id === 'echo') {
      const delay = context.createDelay(MAX_GAP_SEC);
      input.connect(delay).connect(amount).connect(volume);
      amount.connect(delay);
      return { id, amount, delay, stop: () => { input.disconnect(delay); amount.disconnect(); } };
    }
    const response = roomResponse(id, context.sampleRate, Math.min(2, this.channels));
    const buffer = new AudioBuffer({ length: response[0]!.length, numberOfChannels: response.length, sampleRate: context.sampleRate });
    response.forEach((plane, channel) => buffer.copyToChannel(plane, channel));
    const room = context.createConvolver();
    // 要在放進反應之前設定，不然瀏覽器會自己調整音量。
    room.normalize = false;
    room.buffer = buffer;
    input.connect(room).connect(amount).connect(volume);
    return { id, amount, stop: () => { input.disconnect(room); amount.disconnect(); } };
  }
}
