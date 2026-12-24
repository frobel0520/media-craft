import { type InputVideoTrack, type Output, type VideoEncodingConfig, VideoSampleSink, VideoSampleSource } from 'mediabunny';
import type { Timeline } from './cuts';
import { MAX_FPS } from './video-speed';

/** 縮時每秒幾格。一定會略過很多格，30 格就夠順；原本的格數不夠時不重複同一格。 */
export function timelapseFps(speed: number, sourceFps: number, wantedFps: number): number {
  return Math.min(wantedFps || Math.min(MAX_FPS, Math.max(30, sourceFps)), sourceFps * speed);
}

/** WebM 的時間只記到毫秒，差一點點時不要忽前忽後。 */
const ROUNDING_SEC = 0.001;

interface TimelapseRequest {
  track: InputVideoTrack;
  output: Output;
  video: VideoEncodingConfig;
  /** 時間從輸出的開頭算起，`startSec` 是那一刻在原本影片的時間。 */
  timeline: Timeline;
  startSec: number;
  speed: number;
  fps: number;
  onProgress: (percent: number) => void;
  isCancelled: () => boolean;
}

/** 只取縮時用得到的那幾格，用不到的盡量連解碼都略過，長影片才不用等很久。 */
export async function encodeTimelapse({ track, output, video, timeline, startSec, speed, fps, onProgress, isCancelled }: TimelapseRequest): Promise<void> {
  const count = Math.max(1, Math.round((timeline.length / speed) * fps));
  const times = Array.from({ length: count }, (_, index) => startSec + timeline.toSource((index / fps) * speed) + ROUNDING_SEC);
  const source = new VideoSampleSource(video);
  output.addVideoTrack(source);
  try {
    await output.start();
    let index = 0;
    for await (const sample of new VideoSampleSink(track).samplesAtTimestamps(times)) {
      if (isCancelled()) {
        sample?.close();
        break;
      }
      if (sample) {
        sample.setTimestamp(index / fps);
        sample.setDuration(1 / fps);
        try {
          await source.add(sample);
        } finally {
          sample.close();
        }
      }
      onProgress(Math.min(99, Math.round((++index / count) * 100)));
    }
    if (isCancelled()) return await output.cancel();
    source.close();
    await output.finalize();
  } catch (error) {
    await output.cancel().catch(() => undefined);
    if (!isCancelled()) throw error;
  }
}
