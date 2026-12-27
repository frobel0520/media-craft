import type { Stereo } from './audio-join';
import { STEPS_PER_SEC } from './loudness';
import { Limiter } from './music-mix';

/** 逐段處理聲音的工具：放進一段，取回目前算得出來的部分；可能是空的。 */
export interface SoundFilter {
  push: (planes: readonly Float32Array[]) => Float32Array[];
  finish: () => Float32Array[];
}

/** 把好幾段接成一段。 */
export function joinPlanes(blocks: ReadonlyArray<readonly Float32Array[]>, channels: number): Float32Array[] {
  const length = blocks.reduce((sum, [plane]) => sum + plane!.length, 0);
  return Array.from({ length: channels }, (_, channel) => {
    const whole = new Float32Array(length);
    let at = 0;
    for (const block of blocks) {
      whole.set(block[channel]!, at);
      at += block[channel]!.length;
    }
    return whole;
  });
}

/** 依序經過好幾個工具；前面的結束後，剩下的聲音還要經過後面的。 */
export function chainFilters(filters: readonly SoundFilter[], channels: number): SoundFilter {
  const run = (planes: readonly Float32Array[], from: number) => filters.slice(from).reduce((sound, filter) => filter.push(sound), planes) as Float32Array[];
  return {
    push: (planes) => run(planes, 0),
    finish: () => joinPlanes(filters.map((filter, index) => run(filter.finish(), index + 1)), channels),
  };
}

/** 太大聲的瞬間先平順地調小，不會破音。幾個聲道都一起壓低，左右的位置才不會跑掉。 */
export class SoundLimiter implements SoundFilter {
  private readonly limiter = new Limiter();
  private readonly step: number;

  constructor(sampleRate: number, private readonly channels: number) {
    this.step = Math.max(1, Math.round(sampleRate / STEPS_PER_SEC));
  }

  push(planes: readonly Float32Array[]): Float32Array[] {
    const done: Float32Array[][] = [];
    for (let from = 0; from < planes[0]!.length; from += this.step) {
      done.push(...this.limiter.push(planes.map((plane) => plane.subarray(from, from + this.step)) as unknown as Stereo));
    }
    return joinPlanes(done, this.channels);
  }

  finish(): Float32Array[] {
    return joinPlanes([...this.limiter.end()], this.channels);
  }
}

/** 整段調大或調小。 */
export const volumeFilter = (gain: number, channels: number): SoundFilter => ({
  push: (planes) => planes.map((plane) => plane.map((value) => value * gain)),
  finish: () => Array.from({ length: channels }, () => new Float32Array(0)),
});
