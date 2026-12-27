import { AudioSampleSink } from 'mediabunny';
import { Resampler } from './audio-resample';
import { takePlanes } from './audio-sample';
import { arrangePlanes } from './audio-sides';
import type { VideoSound } from './music-track';
import { chainFilters, joinPlanes, SoundLimiter, volumeFilter, type SoundFilter } from './sound-filter';
import { spaceFilter, spaceGain } from './space';
import { openVideo } from './video-fast';
import { soundChanger } from './voice';

/** 先算好幾秒；算太多的話，按暫停就白算了。 */
const AHEAD_SEC = 1.5;
/** 湊滿這麼長才送出去；太短的話，每段的接縫太多。 */
const PIECE_SEC = 0.15;

/** 播放影片時，用變聲與加上回音後的聲音代替原本的。傳回停止的方法。 */
export function playChanged(
  context: AudioContext, video: HTMLVideoElement, file: File, { voice, space, sides = 'keep', originalVolume }: VideoSound, isMuted: () => boolean, onError: () => void,
): () => void {
  let stopped = false;
  let wake: () => void = () => undefined;
  const nodes = new Set<AudioBufferSourceNode>();
  const input = openVideo(file);
  // 播放器上的音量與靜音一樣有用。
  const output = context.createGain();
  const follow = () => { output.gain.value = isMuted() ? 0 : video.volume; };
  follow();
  video.addEventListener('volumechange', follow);
  output.connect(context.destination);
  const from = video.currentTime;
  const speed = video.playbackRate;

  const play = async () => {
    const track = await input.getPrimaryAudioTrack();
    if (!track || stopped) return;
    let filter: SoundFilter | null = null;
    let format = { rate: 0, channels: 0 };
    /** 播出去的第幾格，以及第一格該在什麼時候播。 */
    let sent = 0;
    let startsAt = 0;
    let waiting: Float32Array[][] = [];
    let ready = 0;
    const { sampleRate } = context;
    const send = (planes: Float32Array[], last = false) => {
      waiting.push(planes);
      ready += planes[0]!.length;
      if (stopped || ready === 0 || (!last && ready < PIECE_SEC * sampleRate)) return;
      const joined = joinPlanes(waiting, planes.length);
      waiting = [];
      ready = 0;
      const { length } = joined[0]!;
      // 準備好的時候影片已經播了一點，照影片目前的位置對上。
      if (sent === 0) startsAt = context.currentTime - (video.currentTime - from) / speed;
      const at = startsAt + sent / sampleRate;
      sent += length;
      const late = Math.max(0, context.currentTime + 0.01 - at);
      if (late >= length / sampleRate) return;
      const buffer = new AudioBuffer({ length, numberOfChannels: joined.length, sampleRate });
      joined.forEach((plane, channel) => buffer.getChannelData(channel).set(plane));
      const node = context.createBufferSource();
      node.buffer = buffer;
      node.connect(output);
      node.onended = () => nodes.delete(node);
      node.start(at + late, late);
      nodes.add(node);
    };
    for await (const sample of new AudioSampleSink(track).samples(from)) {
      const early = Math.max(0, Math.round((from - sample.timestamp) * sample.sampleRate));
      const piece = !stopped && early < sample.numberOfFrames ? sample.trim(early) : null;
      sample.close();
      if (stopped) {
        piece?.close();
        return;
      }
      if (!piece) continue;
      const { sampleRate: rate } = piece;
      const planes = arrangePlanes(takePlanes(piece), sides);
      const channels = planes.length;
      if (!filter || format.rate !== rate || format.channels !== channels) {
        format = { rate, channels };
        filter = chainFilters([
          soundChanger({ speed, semitones: 0, voice }, rate, channels),
          // 和播放的取樣率一樣，每段接起來才沒有縫。
          new Resampler(rate, sampleRate, channels),
          volumeFilter(originalVolume * (space ? spaceGain(space, 0.9) : 1), channels),
          ...(space ? [spaceFilter(space, sampleRate, channels)] : []),
          new SoundLimiter(sampleRate, channels),
        ], channels);
      }
      send(filter.push(planes));
      const ahead = startsAt + sent / sampleRate - context.currentTime - AHEAD_SEC;
      if (sent > 0 && ahead > 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
          window.setTimeout(resolve, ahead * 1000);
        });
      }
    }
    if (filter) send(filter.finish(), true);
  };
  void play().catch(() => { if (!stopped) onError(); }).finally(() => input.dispose());
  return () => {
    stopped = true;
    video.removeEventListener('volumechange', follow);
    wake();
    for (const node of nodes) node.stop();
  };
}
