import { AudioSample, type VideoSample } from 'mediabunny';
import { joinGain, toSampleSpans, type SampleSpan, type Timeline } from './cuts';
import { fadePlanes, type FadeTimes } from './video-fade';

/** 差不到一毫秒的格是時間的誤差，不是真的畫面。 */
export const MIN_FRAME_SEC = 0.001;

/** 依序套用兩個步驟，並釋放中間產生、最後沒有用到的內容。沒有的步驟就略過。 */
export function chain<T extends { close: () => void }>(
  first: ((sample: T) => T[]) | null | undefined, second: ((sample: T) => T[]) | null | undefined,
): ((sample: T) => T[]) | undefined {
  if (!first || !second) return first ?? second ?? undefined;
  return (sample) => first(sample).flatMap((part) => {
    const parts = second(part);
    if (part !== sample && !parts.includes(part)) part.close();
    return parts;
  });
}

/** 這一格出現在時間軸的哪幾段：第幾段、離那一段開頭多久、多長（變速前）。停在畫面上很久的一格可能跨過好幾段。 */
export function framesInside({ pieces }: Timeline, { timestamp, duration }: { timestamp: number; duration: number }) {
  return pieces.flatMap(({ startSec, endSec }, index) => {
    const from = Math.max(timestamp, startSec);
    const length = Math.min(timestamp + duration, endSec) - from;
    // 有些檔案沒有記錄每一格多長，只看它的時間在不在範圍裡。
    const isShown = duration > 0 ? length >= MIN_FRAME_SEC : timestamp >= startSec && timestamp < endSec;
    return isShown ? [{ index, offset: from - startSec, length: Math.max(0, length) }] : [];
  });
}

/** 只留下時間軸上的畫面，後面的往前移補上空隙。 */
export function cutFrames(timeline: Timeline): (sample: VideoSample) => VideoSample[] {
  return (sample) => framesInside(timeline, sample).map(({ index: piece, offset, length }, index) => {
    const part = index === 0 ? sample : sample.clone();
    part.setTimestamp(timeline.pieces[piece]!.at + offset);
    part.setDuration(length);
    return part;
  });
}

/** 只留下時間軸上的聲音，後面的往前移，接合處淡出淡入。 */
export function cutSound({ pieces }: Timeline): (sample: AudioSample) => AudioSample[] {
  let spans: { rate: number; list: SampleSpan[] } | null = null;
  return (sample) => {
    const { sampleRate, numberOfChannels, numberOfFrames, timestamp } = sample;
    const start = Math.round(timestamp * sampleRate);
    // 可能有上百段，不必每一小塊聲音都重算一次。
    if (spans?.rate !== sampleRate) spans = { rate: sampleRate, list: toSampleSpans(pieces, sampleRate) };
    return spans.list.flatMap((span) => {
      const from = Math.max(start, span.first);
      const count = Math.min(start + numberOfFrames, span.last) - from;
      if (count <= 0) return [];
      const data = new Float32Array(count * numberOfChannels);
      for (let planeIndex = 0; planeIndex < numberOfChannels; planeIndex++) {
        const plane = data.subarray(planeIndex * count, (planeIndex + 1) * count);
        sample.copyTo(plane, { planeIndex, format: 'f32-planar', frameOffset: from - start, frameCount: count });
        for (let index = 0; index < count; index++) plane[index]! *= joinGain(span, from + index, sampleRate);
      }
      return [new AudioSample({ data, format: 'f32-planar', numberOfChannels, sampleRate, timestamp: (span.at + from - span.first) / sampleRate })];
    });
  };
}

/** 開頭淡入、結尾淡出；時間從輸出的開頭算起。 */
export function fadeSound(fade: FadeTimes, totalSec: number): (sample: AudioSample) => AudioSample[] {
  return (sample) => {
    const { sampleRate, numberOfChannels, numberOfFrames, timestamp } = sample;
    if (timestamp >= fade.inSec && timestamp + numberOfFrames / sampleRate <= totalSec - fade.outSec) return [sample];
    const data = new Float32Array(numberOfFrames * numberOfChannels);
    const planes = Array.from({ length: numberOfChannels }, (_, planeIndex) => {
      const plane = data.subarray(planeIndex * numberOfFrames, (planeIndex + 1) * numberOfFrames);
      sample.copyTo(plane, { planeIndex, format: 'f32-planar' });
      return plane;
    });
    fadePlanes(planes, fade, timestamp, sampleRate, totalSec);
    return [new AudioSample({ data, format: 'f32-planar', numberOfChannels, sampleRate, timestamp })];
  };
}
