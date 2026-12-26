import { Fft } from './fft';

/** 分析與還原各乘一次，重疊四次相加剛好是 2。 */
const makeWindow = (size: number) => Float64Array.from({ length: size }, (_, index) => Math.sin((Math.PI * (index + 0.5)) / size));

/** 把聲音切成一格一格重疊的頻譜。兩個聲道合成一個複數一起算，省一半時間。 */
export class Spectra {
  readonly bins: number;
  readonly pairs: Array<{ re: Float64Array; im: Float64Array }>;
  /** 每個頻率的能量，所有聲道加總。 */
  readonly power: Float64Array;
  readonly window: Float64Array;
  readonly fft: Fft;
  private input: Float32Array[];

  constructor(readonly size: number, readonly channels: number, readonly hop: number, padding = 0) {
    this.bins = this.size / 2 + 1;
    this.fft = new Fft(this.size);
    this.window = makeWindow(this.size);
    this.power = new Float64Array(this.bins);
    this.pairs = Array.from({ length: Math.ceil(channels / 2) }, () => ({ re: new Float64Array(this.size), im: new Float64Array(this.size) }));
    this.input = Array.from({ length: channels }, () => new Float32Array(padding));
  }

  /** 每湊滿一格就算出頻譜，呼叫 `onFrame`。 */
  push(planes: readonly Float32Array[], onFrame: () => void): void {
    const { size, hop } = this;
    this.input = this.input.map((kept, channel) => {
      const joined = new Float32Array(kept.length + planes[channel]!.length);
      joined.set(kept);
      joined.set(planes[channel]!, kept.length);
      return joined;
    });
    let from = 0;
    for (; from + size <= this.input[0]!.length; from += hop) {
      this.transform(from);
      onFrame();
    }
    this.input = this.input.map((samples) => samples.slice(from));
  }

  private transform(from: number): void {
    const { size, window, power } = this;
    power.fill(0);
    this.pairs.forEach(({ re, im }, pair) => {
      const left = this.input[pair * 2]!;
      const right = this.input[pair * 2 + 1];
      for (let index = 0; index < size; index++) {
        re[index] = left[from + index]! * window[index]!;
        im[index] = right ? right[from + index]! * window[index]! : 0;
      }
      this.fft.forward(re, im);
      for (let bin = 0; bin < power.length; bin++) {
        const mirror = (size - bin) & (size - 1);
        power[bin]! += (re[bin]! ** 2 + im[bin]! ** 2 + re[mirror]! ** 2 + im[mirror]! ** 2) / 2;
      }
    });
  }
}

/**
 * 逐格改變頻譜，再接回連續的聲音。輸出的總長度和輸入一樣，會晚幾格才拿得到。
 * 繼承後在 `change` 直接修改 `spectra.pairs`。
 */
export abstract class SpectrumFilter {
  protected readonly spectra: Spectra;
  private readonly overlap: Float64Array[];
  private skip: number;
  private received = 0;
  private emitted = 0;

  protected constructor(size: number, channels: number) {
    const hop = size / 4;
    // 開頭補空白，第一個取樣才會和其他的一樣重疊四次。
    this.skip = size - hop;
    this.spectra = new Spectra(size, channels, hop, this.skip);
    this.overlap = Array.from({ length: channels }, () => new Float64Array(size));
  }

  protected abstract change(): void;

  push(planes: readonly Float32Array[]): Float32Array[] {
    this.received += planes[0]!.length;
    return this.run(planes);
  }

  /** 沒有更多聲音了，取回剩下的。 */
  finish(): Float32Array[] {
    return this.run(this.overlap.map(() => new Float32Array(this.spectra.size + this.spectra.hop)));
  }

  private run(planes: readonly Float32Array[]): Float32Array[] {
    const { hop } = this.spectra;
    const pieces: Float32Array[][] = this.overlap.map(() => []);
    this.spectra.push(planes, () => {
      this.change();
      this.rebuild();
      const from = Math.min(hop, this.skip);
      this.skip -= from;
      const to = Math.min(hop, from + this.received - this.emitted);
      this.overlap.forEach((samples, channel) => {
        if (to > from) pieces[channel]!.push(Float32Array.from(samples.subarray(from, to)));
        samples.copyWithin(0, hop);
        samples.fill(0, samples.length - hop);
      });
      this.emitted += Math.max(0, to - from);
    });
    return pieces.map(concat);
  }

  private rebuild(): void {
    const { overlap, spectra: { size, pairs, fft, window } } = this;
    pairs.forEach(({ re, im }, pair) => {
      fft.inverse(re, im);
      [re, im].forEach((samples, side) => {
        const target = overlap[pair * 2 + side];
        if (target) for (let index = 0; index < size; index++) target[index]! += (samples[index]! * window[index]!) / 2;
      });
    });
  }
}

function concat(pieces: Float32Array[]): Float32Array {
  const joined = new Float32Array(pieces.reduce((sum, { length }) => sum + length, 0));
  let offset = 0;
  for (const piece of pieces) {
    joined.set(piece, offset);
    offset += piece.length;
  }
  return joined;
}
