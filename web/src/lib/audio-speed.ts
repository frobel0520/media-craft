import { TimeStretcher } from './time-stretch';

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

/** 從第 `first` 格到第 `last` 格變速，音高不變。一次只算大約半秒，畫面才不會停住，試聽也能邊算邊播。 */
export function* stretchPieces(source: AudioBuffer, first: number, last: number, speed: number): Generator<Float32Array[], void> {
  const channels = Array.from({ length: source.numberOfChannels }, (_, channel) => source.getChannelData(channel));
  const stretcher = new TimeStretcher(speed, source.sampleRate, channels.length);
  const step = Math.max(1, Math.round(source.sampleRate / 2));
  for (let from = first; from < last; from += step) {
    yield stretcher.push(channels.map((samples) => samples.subarray(from, Math.min(last, from + step))));
  }
  yield stretcher.finish();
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

/** 選取的片段變速後的整段聲音。要中途停止時，在 `onProgress` 丟出錯誤。 */
export async function changeAudioSpeed(
  source: AudioBuffer, startSec: number, endSec: number, speed: number, onProgress: (percent: number) => void,
): Promise<AudioBuffer> {
  const first = Math.round(startSec * source.sampleRate);
  const last = Math.min(source.length, Math.round(endSec * source.sampleRate));
  const length = Math.round((last - first) / speed);
  if (length < 1) throw new Error('選取的區間太短');
  let result: AudioBuffer;
  try {
    result = new AudioBuffer({ length, numberOfChannels: source.numberOfChannels, sampleRate: source.sampleRate });
  } catch {
    throw new Error('這段太長，裝置的記憶體不夠。請縮短選取區間，或選快一點的速度');
  }
  let at = 0;
  for (const planes of stretchPieces(source, first, last, speed)) {
    planes.forEach((plane, channel) => result.getChannelData(channel).set(plane, at));
    at += planes[0]!.length;
    onProgress(Math.floor((at / length) * 100));
    await breathe();
  }
  return result;
}

/** 先排好這麼多段，算下一段時聲音才不會斷。 */
const PIECES_AHEAD = 3;

/** 邊算邊播，不必等整段變速完。要停止時關掉 `context`。 */
export function playPieces(context: AudioContext, pieces: Iterator<Float32Array[]>, sampleRate: number, onEnd: () => void): void {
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
    node.connect(context.destination);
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
