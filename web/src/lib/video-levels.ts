import { AudioSampleSink } from 'mediabunny';
import { takePlanes } from './audio-sample';
import { LevelMeter, type Levels } from './silence';
import { openVideo } from './video-fast';

/** 讀出影片聲音每一刻的音量。邊讀邊算，很長的影片也不必把聲音全部放進記憶體。 */
export async function measureVideo(file: File, durationSec: number, onProgress: (percent: number) => void, signal: AbortSignal): Promise<Levels> {
  const input = openVideo(file);
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('這部影片沒有聲音');
    if (!await track.canDecode()) throw new Error('這個瀏覽器讀不到這部影片的聲音');
    const meter = new LevelMeter();
    let shown = -1;
    for await (const sample of new AudioSampleSink(track).samples()) {
      const { sampleRate, timestamp } = sample;
      meter.add(takePlanes(sample), sampleRate, timestamp);
      signal.throwIfAborted();
      const percent = Math.min(100, Math.floor((timestamp / durationSec) * 100));
      if (percent > shown) onProgress(shown = percent);
    }
    return meter.finish(durationSec);
  } finally {
    input.dispose();
  }
}
