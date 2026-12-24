import { AudioSample, type VideoSample } from 'mediabunny';
import { TimeStretcher } from './time-stretch';

/** 沒有指定影格率時的上限：螢幕多半是 60 Hz，再多也看不出差別，只會讓檔案變大。 */
export const MAX_FPS = 60;

function planFrames(speed: number, sourceFps: number, fpsLimit: number) {
  const fps = sourceFps * speed;
  // 多留半格：29.97 之類的影片加快一倍是 59.94，不算超過 60。
  const allowed = fpsLimit + 0.5;
  const parts = Math.max(1, Math.round(1 / speed));
  return { fps, allowed, copies: fps * parts <= allowed ? parts : 1 };
}

/** `retimeFrames` 處理後每秒大約有幾格。 */
export function retimedFps(speed: number, sourceFps: number, fpsLimit: number): number {
  const { fps, allowed, copies } = planFrames(speed, sourceFps, fpsLimit);
  return fps > allowed ? fpsLimit : fps * copies;
}

/**
 * 改每一格出現的時間，加快後超過影格率上限時才丟掉多的格。
 *
 * 放慢一半以上時，把一格拆成接續的兩格（畫面相同）：有些編碼器一律當每秒 30 格分配位元，
 * 每秒格數太少時分到的位元跟著變少，畫質會比設定的差。
 */
export function retimeFrames(speed: number, sourceFps: number, fpsLimit: number): (sample: VideoSample) => VideoSample[] {
  const { fps, allowed, copies } = planFrames(speed, sourceFps, fpsLimit);
  let lastSlot = -1;
  return (sample) => {
    const timestamp = sample.timestamp / speed;
    if (fps > allowed) {
      // 加一點餘裕：有些格式的時間只記到毫秒，剛好落在邊界時不要忽前忽後。
      const slot = Math.floor(timestamp * fpsLimit + 0.1);
      if (slot <= lastSlot) return [];
      lastSlot = slot;
    }
    const duration = sample.duration / speed / copies;
    return Array.from({ length: copies }, (_, index) => {
      const part = index === 0 ? sample : sample.clone();
      part.setTimestamp(timestamp + index * duration);
      part.setDuration(duration);
      return part;
    });
  };
}

/** 聲音中間斷掉超過這個長度就重新對齊時間，不把前後接在一起。 */
const GAP_SEC = 0.05;
/** 音軌記錄的結尾和實際解出來的可能差一點，差不到半塊就當作到底了。 */
const END_TOLERANCE_SEC = 0.01;

/**
 * 改變聲音的長度、保留音高。轉檔流程不會通知哪一塊是最後一塊，
 * 所以要給聲音結束的時間（變速前），到了才補完最後一小段。
 */
export function stretchAudio(speed: number, endSec: number): (sample: AudioSample) => AudioSample[] {
  let stretcher: TimeStretcher | null = null;
  let expectedEnd = endSec - END_TOLERANCE_SEC;
  let startSec = 0;
  let received = 0;
  let emitted = 0;

  return (sample) => {
    const { sampleRate, numberOfChannels, numberOfFrames, timestamp } = sample;
    const output: AudioSample[] = [];
    const emit = (planes: Float32Array[]) => {
      const frames = planes[0]!.length;
      if (frames === 0) return;
      const data = new Float32Array(frames * numberOfChannels);
      planes.forEach((plane, channel) => data.set(plane, channel * frames));
      output.push(new AudioSample({ data, format: 'f32-planar', numberOfChannels, sampleRate, timestamp: startSec / speed + emitted / sampleRate }));
      emitted += frames;
    };

    if (stretcher && timestamp - (startSec + received / sampleRate) > GAP_SEC) {
      emit(stretcher.finish());
      stretcher = null;
    }
    if (!stretcher) {
      stretcher = new TimeStretcher(speed, sampleRate, numberOfChannels);
      startSec = timestamp;
      received = 0;
      emitted = 0;
    }
    emit(stretcher.push(Array.from({ length: numberOfChannels }, (_, planeIndex) => {
      const plane = new Float32Array(numberOfFrames);
      sample.copyTo(plane, { planeIndex, format: 'f32-planar' });
      return plane;
    })));
    received += numberOfFrames;
    if (startSec + received / sampleRate >= expectedEnd) {
      emit(stretcher.finish());
      stretcher = null;
      // 萬一後面還有聲音（記錄的結尾太早），就當作不知道結尾，頂多少掉最後 0.05 秒。
      expectedEnd = Infinity;
    }
    return output;
  };
}
