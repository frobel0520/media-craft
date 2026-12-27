import { Biquads, type Biquad } from './biquad';
import { SoundLimiter, type SoundFilter } from './sound-filter';

/**
 * 把低音、中音、高音分開調大或調小。
 *
 * 五個濾波器前後串在一起。公式和瀏覽器內建的 `BiquadFilterNode` 相同（W3C Web Audio API 規格），
 * 所以試聽用瀏覽器內建的，調整時立刻聽得到；輸出時用這裡的，不必一次把整段放進記憶體。
 */
export const EQ_BANDS = [
  { label: '低音', hz: 100, type: 'lowshelf' },
  { label: '中低音', hz: 300, type: 'peaking' },
  { label: '中音', hz: 1000, type: 'peaking' },
  { label: '中高音', hz: 3500, type: 'peaking' },
  { label: '高音', hz: 9000, type: 'highshelf' },
] as const satisfies ReadonlyArray<{ label: string; hz: number; type: BiquadFilterType }>;

/** 中間三段的寬度，大約一個半八度。 */
export const EQ_WIDTH = 0.9;
/** 每一段最多調整幾 dB。 */
export const EQ_LIMIT_DB = 12;

/** 每一段調幾 dB，順序和 `EQ_BANDS` 相同。 */
export type Tone = readonly [number, number, number, number, number];
export const FLAT: Tone = [0, 0, 0, 0, 0];

export const TONES: ReadonlyArray<{ id: string; label: string; tone: Tone }> = [
  { id: 'flat', label: '維持原本', tone: FLAT },
  { id: 'bass', label: '低音加強', tone: [6, 2, 0, 0, 0] },
  { id: 'deep', label: '重低音', tone: [10, 3, -1, 0, 0] },
  { id: 'bright', label: '高音更亮', tone: [0, 0, 0, 3, 6] },
  { id: 'voice', label: '說話更清楚', tone: [-6, -2, 1, 5, 2] },
  { id: 'soft', label: '柔和，不刺耳', tone: [1, 0, 0, -4, -6] },
];

const same = (one: Tone, other: Tone) => one.every((db, band) => db === other[band]);
export const isFlat = (tone: Tone): boolean => same(tone, FLAT);
/** 剛好是哪一組；自己調過的是 `undefined`。 */
export const toneName = (tone: Tone) => TONES.find((each) => same(each.tone, tone));

export function bandFilter(band: number, db: number, sampleRate: number): Biquad {
  const { hz, type } = EQ_BANDS[band]!;
  const turn = Math.PI * Math.min(1, (hz * 2) / sampleRate);
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const a = 10 ** (db / 40);
  if (type === 'peaking') {
    const alpha = sin / (2 * EQ_WIDTH);
    const top = 1 + alpha / a;
    return [(1 + alpha * a) / top, (-2 * cos) / top, (1 - alpha * a) / top, (-2 * cos) / top, (1 - alpha / a) / top];
  }
  // 高音那一段和低音對稱，只差正負號。
  const side = type === 'lowshelf' ? 1 : -1;
  const slope = Math.SQRT2 * sin * Math.sqrt(a);
  const [up, down] = [a + 1, a - 1];
  const top = up + side * down * cos + slope;
  return [
    (a * (up - side * down * cos + slope)) / top,
    (2 * side * a * (down - side * up * cos)) / top,
    (a * (up - side * down * cos - slope)) / top,
    (-2 * side * (down + side * up * cos)) / top,
    (up + side * down * cos - slope) / top,
  ];
}

const bandFilters = (tone: Tone, sampleRate: number, channels: number) => (
  new Biquads(tone.flatMap((db, band) => (db ? [bandFilter(band, db, sampleRate)] : [])), channels)
);

/** 挑最大聲的幾小段來量，長錄音也不必等。 */
const PROBES = 24;
const PROBE_SEC = 0.25;
/** 調整後最大聲的地方留一點空間。 */
const CEILING = 0.97;

/**
 * 調大某一段可能會破音，先把整段調小多少才放得下；不會破音時是 1。
 * 回傳的函式可以重複用：拖曳調整時只算挑出來的那幾小段。
 */
export function toneGains(source: AudioBuffer, first: number, last: number): (tone: Tone) => number {
  const channels = Array.from({ length: source.numberOfChannels }, (_, channel) => source.getChannelData(channel));
  const size = Math.max(1, Math.round(source.sampleRate * PROBE_SEC));
  let spots: { from: number; peak: number }[] | null = null;
  const findSpots = () => {
    const found: { from: number; peak: number }[] = [];
    for (let from = first; from < last; from += size) {
      let peak = 0;
      for (const samples of channels) for (let at = from; at < Math.min(last, from + size); at += 3) peak = Math.max(peak, Math.abs(samples[at]!));
      found.push({ from, peak });
    }
    return found.sort((one, other) => other.peak - one.peak).slice(0, PROBES);
  };
  return (tone) => {
    if (isFlat(tone)) return 1;
    spots ??= findSpots();
    // 原本就滿到頂的錄音，不必因為調整而變得更小聲。
    const ceiling = Math.max(CEILING, Math.min(1, spots[0]?.peak ?? 0));
    let peak = ceiling;
    for (const { from } of spots) {
      // 從前一小段開始算，濾波器才會穩定。
      const start = Math.max(first, from - size);
      const planes = bandFilters(tone, source.sampleRate, channels.length).run(channels.map((samples) => samples.subarray(start, Math.min(last, from + size))));
      for (const plane of planes) for (const value of plane) peak = Math.max(peak, Math.abs(value));
    }
    return ceiling / peak;
  };
}

/** 依序放進聲音，調整後交回。量的時候沒遇到的大聲瞬間再壓低，不會破音。 */
export class Equalizer implements SoundFilter {
  private readonly bands: Biquads;
  private readonly limiter: SoundLimiter;

  constructor(tone: Tone, private readonly gain: number, sampleRate: number, channels: number) {
    this.bands = bandFilters(tone, sampleRate, channels);
    this.limiter = new SoundLimiter(sampleRate, channels);
  }

  push(planes: readonly Float32Array[]): Float32Array[] {
    return this.limiter.push(this.bands.run(planes, this.gain));
  }

  finish(): Float32Array[] {
    return this.limiter.finish();
  }
}

/** 試聽用：接在喇叭前面，播放時也能調。 */
export class LiveTone {
  readonly input: AudioNode;
  private readonly bands: BiquadFilterNode[];
  private readonly volume: GainNode;
  private waiting = 0;

  constructor(private readonly context: AudioContext, private readonly gains: (tone: Tone) => number, tone: Tone, output: AudioNode = context.destination) {
    this.bands = EQ_BANDS.map(({ hz, type }) => {
      const node = context.createBiquadFilter();
      node.type = type;
      node.frequency.value = Math.min(hz, context.sampleRate / 2);
      if (type === 'peaking') node.Q.value = EQ_WIDTH;
      return node;
    });
    this.volume = context.createGain();
    [...this.bands, this.volume].reduce<AudioNode>((from, to) => from.connect(to), this.input = context.createGain()).connect(output);
    this.bands.forEach((node, band) => { node.gain.value = tone[band]!; });
    this.volume.gain.value = gains(tone);
  }

  change(tone: Tone) {
    // 慢慢變過去，才不會有「啪」的一聲。
    this.bands.forEach((node, band) => node.gain.setTargetAtTime(tone[band]!, this.context.currentTime, 0.03));
    // 量會不會破音比較久，拖曳停下來再量，畫面才不會卡。
    clearTimeout(this.waiting);
    this.waiting = window.setTimeout(() => {
      if (this.context.state !== 'closed') this.volume.gain.setTargetAtTime(this.gains(tone), this.context.currentTime, 0.03);
    }, 80);
  }
}
