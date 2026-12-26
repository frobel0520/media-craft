import { SpectrumFilter } from './spectra';

/**
 * 把人聲變小聲，做成伴奏。
 *
 * 歌曲的主唱通常放在正中間，左右兩邊一模一樣；樂器會分在兩邊。所以逐個頻率找出兩邊共同的部分，再從兩邊扣掉。
 * 假設扣掉之後左右互不相關（L−C 和 R−C 垂直），解出來的共同部分是 C = (L+R)／2 × (1 − |L−R|／|L+R|)。
 * 和直接把兩邊相減不同，結果還是立體聲；低音不處理，貝斯和大鼓才會留著。
 */

export type VocalLevel = 'guide' | 'remove';
export const VOCAL_LEVELS: ReadonlyArray<{ id: VocalLevel; label: string }> = [
  { id: 'remove', label: '盡量去掉，做伴奏' },
  { id: 'guide', label: '變小聲，方便跟唱' },
];
/** 扣掉多少；`guide` 大約降低 10 dB。 */
const SHARE: Record<VocalLevel, number> = { remove: 1, guide: 0.7 };

/** 人聲在這個頻率以上才處理，中間慢慢增加。 */
const LOW_HZ = [130, 200] as const;

/** 一次分析大約 0.09 秒，才分得開相近的音。 */
const frameSize = (sampleRate: number) => 2 ** Math.max(6, Math.round(Math.log2(sampleRate * 0.09)));

/** 兩個聲道的聲音，依序放進來。 */
export class VocalReducer extends SpectrumFilter {
  /** 每個頻率扣掉多少。 */
  private readonly share: Float64Array;

  constructor(sampleRate: number, level: VocalLevel) {
    super(frameSize(sampleRate), 2);
    const { bins, size } = this.spectra;
    this.share = Float64Array.from({ length: bins }, (_, bin) => {
      const hz = (bin * sampleRate) / size;
      return SHARE[level] * Math.min(1, Math.max(0, (hz - LOW_HZ[0]) / (LOW_HZ[1] - LOW_HZ[0])));
    });
  }

  protected change(): void {
    const { share, spectra: { size, bins } } = this;
    // 左聲道放在實部、右聲道放在虛部一起轉換，所以要和對稱的頻率一起看才分得開。
    const { re, im } = this.spectra.pairs[0]!;
    for (let bin = 1; bin < bins - 1; bin++) {
      if (!share[bin]) continue;
      const mirror = size - bin;
      const leftRe = (re[bin]! + re[mirror]!) / 2;
      const leftIm = (im[bin]! - im[mirror]!) / 2;
      const rightRe = (im[bin]! + im[mirror]!) / 2;
      const rightIm = (re[mirror]! - re[bin]!) / 2;
      const [sumRe, sumIm] = [leftRe + rightRe, leftIm + rightIm];
      const together = sumRe ** 2 + sumIm ** 2;
      const apart = (leftRe - rightRe) ** 2 + (leftIm - rightIm) ** 2;
      if (apart >= together) continue;
      const scale = (share[bin]! * (1 - Math.sqrt(apart / together))) / 2;
      const [middleRe, middleIm] = [sumRe * scale, sumIm * scale];
      re[bin]! -= middleRe - middleIm;
      im[bin]! -= middleRe + middleIm;
      re[mirror]! -= middleRe + middleIm;
      im[mirror]! -= middleRe - middleIm;
    }
  }
}

/** 兩邊的差別比這個比例還小（-40 dB）就當作一模一樣。 */
const SAME_RATIO = 1e-4;

/** 分不出人聲時說明原因，可以處理時是空字串。 */
export function vocalProblem(source: AudioBuffer): string {
  if (source.numberOfChannels === 1) return '這段是單聲道，沒有左右的差別，分不出人聲';
  if (source.numberOfChannels > 2) return '超過兩個聲道，不能去人聲';
  const [left, right] = [source.getChannelData(0), source.getChannelData(1)];
  let all = 0;
  let apart = 0;
  // 每隔幾個取樣看一次就夠了，長的歌才不會卡住。
  for (let at = 0; at < left.length; at += 7) {
    all += left[at]! ** 2 + right[at]! ** 2;
    apart += (left[at]! - right[at]!) ** 2;
  }
  return apart <= all * SAME_RATIO ? '左右兩邊的聲音一樣，分不出人聲' : '';
}
