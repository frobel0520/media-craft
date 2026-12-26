import { Resampler } from './audio-resample';
import { Denoiser, NoiseMeter, type DenoiseLevel } from './denoise';
import { Equalizer, toneGains, type Tone } from './equalizer';
import { TimeStretcher } from './time-stretch';
import { VocalReducer, type VocalLevel } from './vocals';

export const AUDIO_SPEEDS = [
  { value: 0.5, label: '0.5x（慢速）' },
  { value: 0.75, label: '0.75x' },
  { value: 1, label: '1x（原速）' },
  { value: 1.25, label: '1.25x' },
  { value: 1.5, label: '1.5x' },
  { value: 1.75, label: '1.75x' },
  { value: 2, label: '2x（快轉）' },
  { value: 2.5, label: '2.5x' },
  { value: 3, label: '3x' },
] as const;

/** 最多升降一個八度。 */
export const MAX_SEMITONES = 12;

/** 速度與音高分開調整。 */
export interface SoundChange {
  speed: number;
  /** 升降幾個半音，負的是降。 */
  semitones: number;
}

/** 升降幾個半音等於頻率變成幾分之幾。分母越大越準，但要準備的權重也越多；這樣的誤差聽不出來。 */
export function pitchFraction(semitones: number): { from: number; to: number } {
  const ratio = 2 ** (semitones / 12);
  let best = { from: Math.round(ratio) || 1, to: 1 };
  for (let to = 1; to <= 400; to++) {
    const from = Math.round(ratio * to);
    if (from > 0 && Math.abs(from / to - ratio) < Math.abs(best.from / best.to - ratio) - 1e-12) best = { from, to };
  }
  return best;
}

/** 逐段處理聲音的工具，例如 `VocalReducer`。 */
interface SoundFilter {
  push: (planes: readonly Float32Array[]) => Float32Array[];
  finish: () => Float32Array[];
}

/** 從第 `first` 格到第 `last` 格，每次讀大約半秒，有 `filter` 就先處理過。 */
export function* soundPieces(source: AudioBuffer, first: number, last: number, filter?: SoundFilter): Generator<Float32Array[], void> {
  const channels = Array.from({ length: source.numberOfChannels }, (_, channel) => source.getChannelData(channel));
  const step = Math.max(1, Math.round(source.sampleRate / 2));
  for (let from = first; from < last; from += step) {
    const planes = channels.map((samples) => samples.subarray(from, Math.min(last, from + step)));
    yield filter ? filter.push(planes) : planes;
  }
  if (filter) yield filter.finish();
}

/**
 * 從第 `first` 格到第 `last` 格改變速度與音高。一次只算大約半秒，畫面才不會停住，試聽也能邊算邊播。
 * 升高音高的做法是先把聲音拉長，再用較快的速度播回原本的長度。
 */
export function* stretchPieces(source: AudioBuffer, first: number, last: number, { speed, semitones }: SoundChange, filter?: SoundFilter): Generator<Float32Array[], void> {
  const { numberOfChannels } = source;
  const { from: faster, to: slower } = pitchFraction(semitones);
  const stretcher = new TimeStretcher((speed * slower) / faster, source.sampleRate, numberOfChannels);
  const resampler = new Resampler(faster, slower, numberOfChannels);
  for (const planes of soundPieces(source, first, last, filter)) yield resampler.push(stretcher.push(planes));
  yield resampler.push(stretcher.finish());
  yield resampler.finish();
}

/** 讓瀏覽器先處理按鈕與畫面。用計時器的話，切到別的分頁會慢到每秒一次。 */
const breathe = () => new Promise<void>((resolve) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    port1.close();
    resolve();
  };
  port2.postMessage(null);
});

/** 選取的片段改變速度與音高後的整段聲音。要中途停止時，在 `onProgress` 丟出錯誤。 */
export async function changeSound(
  source: AudioBuffer, startSec: number, endSec: number, change: SoundChange, onProgress: (percent: number) => void,
): Promise<AudioBuffer> {
  const first = Math.round(startSec * source.sampleRate);
  const last = Math.min(source.length, Math.round(endSec * source.sampleRate));
  const length = Math.round((last - first) / change.speed);
  return gather(source, length, stretchPieces(source, first, last, change), '請縮短選取區間，或選快一點的速度', onProgress);
}

/** 選取的片段把人聲變小聲後的聲音。要中途停止時，在 `onProgress` 丟出錯誤。 */
export async function reduceVocals(
  source: AudioBuffer, startSec: number, endSec: number, level: VocalLevel, onProgress: (percent: number) => void,
): Promise<AudioBuffer> {
  const first = Math.round(startSec * source.sampleRate);
  const last = Math.min(source.length, Math.round(endSec * source.sampleRate));
  return gather(source, last - first, soundPieces(source, first, last, new VocalReducer(source.sampleRate, level)), '請縮短選取區間', onProgress);
}

/** 選取的片段調整低音與高音後的聲音。要中途停止時，在 `onProgress` 丟出錯誤。 */
export async function changeTone(source: AudioBuffer, startSec: number, endSec: number, tone: Tone, onProgress: (percent: number) => void): Promise<AudioBuffer> {
  const { sampleRate, numberOfChannels } = source;
  const first = Math.round(startSec * sampleRate);
  const last = Math.min(source.length, Math.round(endSec * sampleRate));
  const filter = new Equalizer(tone, toneGains(source, first, last)(tone), sampleRate, numberOfChannels);
  return gather(source, last - first, soundPieces(source, first, last, filter), '請縮短選取區間', onProgress);
}

/** 把一段一段算好的聲音接成一整段。 */
async function gather(
  { numberOfChannels, sampleRate }: AudioBuffer, length: number, pieces: Iterable<Float32Array[]>, advice: string, onProgress: (percent: number) => void,
): Promise<AudioBuffer> {
  if (length < 1) throw new Error('選取的區間太短');
  let result: AudioBuffer;
  try {
    result = new AudioBuffer({ length, numberOfChannels, sampleRate });
  } catch {
    throw new Error(`這段太長，裝置的記憶體不夠。${advice}`);
  }
  let at = 0;
  for (const planes of pieces) {
    // 換算取樣率時，總長可能因為四捨五入多出一格。
    planes.forEach((plane, channel) => result.getChannelData(channel).set(plane.subarray(0, length - at), at));
    at = Math.min(length, at + planes[0]!.length);
    onProgress(Math.floor((at / length) * 100));
    await breathe();
  }
  return result;
}

/** 選取的片段去除雜音後的聲音。雜音從整份錄音量，剪掉的停頓也用得上。要中途停止時，在 `onProgress` 丟出錯誤。 */
export async function reduceNoise(
  whole: AudioBuffer, source: AudioBuffer, startSec: number, endSec: number, level: DenoiseLevel, onProgress: (percent: number) => void,
): Promise<AudioBuffer> {
  const { sampleRate, numberOfChannels } = source;
  const step = sampleRate * 2;
  const pieces = (buffer: AudioBuffer, from: number, to: number) => (
    Array.from({ length: numberOfChannels }, (_, channel) => buffer.getChannelData(channel).subarray(from, Math.min(to, from + step)))
  );
  const meter = new NoiseMeter(sampleRate, numberOfChannels);
  for (let from = 0; from < whole.length; from += step) {
    meter.push(pieces(whole, from, whole.length));
    onProgress(Math.floor((from / whole.length) * 20));
    await breathe();
  }
  const first = Math.round(startSec * sampleRate);
  const last = Math.min(source.length, Math.round(endSec * sampleRate));
  if (last - first < 1) throw new Error('選取的區間太短');
  let result: AudioBuffer;
  try {
    result = new AudioBuffer({ length: last - first, numberOfChannels, sampleRate });
  } catch {
    throw new Error('這段太長，裝置的記憶體不夠。請縮短選取區間');
  }
  const denoiser = new Denoiser(meter.profile(), sampleRate, numberOfChannels, level);
  let at = 0;
  const write = (planes: Float32Array[]) => {
    planes.forEach((plane, channel) => result.getChannelData(channel).set(plane, at));
    at += planes[0]!.length;
  };
  for (let from = first; from < last; from += step) {
    write(denoiser.push(pieces(source, from, last)));
    onProgress(20 + Math.floor(((from - first) / (last - first)) * 80));
    await breathe();
  }
  write(denoiser.finish());
  return result;
}

/** 先排好這麼多段，算下一段時聲音才不會斷。 */
const PIECES_AHEAD = 3;

/** 邊算邊播，不必等整段變速完。要停止時關掉 `context`。 */
export function playPieces(context: AudioContext, pieces: Iterator<Float32Array[]>, sampleRate: number, onEnd: () => void, output: AudioNode = context.destination): void {
  let startsAt = 0;
  let waiting = 0;
  const schedule = () => {
    let piece = pieces.next();
    // 剛開始與結尾可能還沒有聲音可以播。
    while (!piece.done && !piece.value[0]!.length) piece = pieces.next();
    if (piece.done) {
      if (!waiting) onEnd();
      return;
    }
    const length = piece.value[0]!.length;
    const buffer = new AudioBuffer({ length, numberOfChannels: piece.value.length, sampleRate });
    piece.value.forEach((plane, channel) => buffer.getChannelData(channel).set(plane));
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(output);
    node.onended = () => {
      waiting--;
      if (context.state !== 'closed') schedule();
    };
    // 裝置太慢來不及算時，寧可停一下，也不要和前一段重疊。
    startsAt = Math.max(startsAt, context.currentTime + 0.02);
    node.start(startsAt);
    startsAt += length / sampleRate;
    waiting++;
  };
  for (let count = 0; count < PIECES_AHEAD; count++) schedule();
}
