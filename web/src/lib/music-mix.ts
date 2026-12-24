import type { Stereo } from './audio-join';

export interface MusicMix {
  music: Stereo;
  /** 配樂從第幾格開始用。 */
  startFrame: number;
  /** 比影片短時從頭重複。 */
  loop: boolean;
  /** 0–1 */
  volume: number;
  /** 影片原本聲音的音量，1 是照原樣。 */
  originalVolume: number;
  /** 影片結束前多久開始淡出；0 是不淡出。 */
  fadeOutFrames: number;
  totalFrames: number;
}

/** 配樂的開頭、結尾與重複的接合處各淡入淡出 5 毫秒（48 kHz），才不會有「啪」一聲。 */
const EDGE_FRAMES = 240;

/** 把配樂加到一段原本的聲音上；`from` 是這一段在輸出裡從第幾格開始。 */
export function addMusic(block: Stereo, from: number, mix: MusicMix): Stereo {
  const length = mix.music[0].length - mix.startFrame;
  const gains = new Float32Array(block[0].length);
  const places = new Uint32Array(block[0].length);
  for (let index = 0; index < gains.length; index++) {
    const frame = from + index;
    const at = mix.loop ? frame % length : frame;
    if (at >= length) break;
    const fade = mix.fadeOutFrames ? Math.max(0, Math.min(1, (mix.totalFrames - frame) / mix.fadeOutFrames)) : 1;
    gains[index] = mix.volume * fade * Math.min(1, (at + 1) / EDGE_FRAMES, (length - at) / EDGE_FRAMES);
    places[index] = mix.startFrame + at;
  }
  return block.map((plane, channel) => plane.map((value, index) => (
    value * mix.originalVolume + mix.music[channel]![places[index]!]! * gains[index]!
  ))) as Stereo;
}

/** 調整一段聲音的音量；調大後可能超過上限，要再經過 `Limiter`。 */
export const scaleSound = (block: Stereo, volume: number): Stereo => block.map((plane) => plane.map((value) => value * volume)) as Stereo;

const CEILING = 0.98;
/** 每一塊（約 20 毫秒）最多回升這麼多，音量才不會忽大忽小。 */
const RECOVER = 0.02;

/** 最大音量是 `peak` 時，要乘上多少才不會超過上限。 */
export const neededGain = (peak: number) => Math.min(1, CEILING / peak);

const peakOf = (block: Stereo) => {
  let peak = 0;
  for (const plane of block) for (const value of plane) peak = Math.max(peak, Math.abs(value));
  return peak;
};

/** 這一塊結束時的音量：下一塊需要更小聲時先降好，變大聲則慢慢回升。 */
export const limitStep = (from: number, need: number, nextNeed = 1) => Math.min(need, nextNeed, from + RECOVER);

/**
 * 聲音調大或加在一起後可能超過上限而破音，太大聲的地方先平順地調小。
 * 要先看下一塊有多大聲，才能在大聲之前降好，所以輸出會晚一塊。
 */
export class Limiter {
  private held: { block: Stereo; need: number } | null = null;
  /** 上一塊結尾的音量。 */
  private gain = 1;

  *push(block: Stereo): Generator<Stereo> {
    const need = neededGain(peakOf(block));
    if (this.held) yield this.release(this.held.block, limitStep(this.gain, this.held.need, need));
    else this.gain = need;
    this.held = { block, need };
  }

  *end(): Generator<Stereo> {
    if (this.held) yield this.release(this.held.block, limitStep(this.gain, this.held.need));
    this.held = null;
  }

  private release(block: Stereo, to: number): Stereo {
    const from = this.gain;
    this.gain = to;
    if (from === 1 && to === 1) return block;
    return block.map((plane) => plane.map((value, index) => value * (from + ((to - from) * (index + 1)) / plane.length))) as Stereo;
  }
}
