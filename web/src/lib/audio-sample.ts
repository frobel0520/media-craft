import { AudioSample } from 'mediabunny';
import type { Stereo } from './audio-join';

/** 取出每個聲道的內容，並釋放原本的資料。 */
export function takePlanes(sample: AudioSample): Float32Array[] {
  const planes = Array.from({ length: sample.numberOfChannels }, (_, planeIndex) => {
    const plane = new Float32Array(sample.numberOfFrames);
    sample.copyTo(plane, { planeIndex, format: 'f32-planar' });
    return plane;
  });
  sample.close();
  return planes;
}

/** 包成要送去壓縮的一段；`frame` 是它在輸出裡從第幾格開始。 */
export function packSample([left, right]: Stereo, numberOfChannels: 1 | 2, sampleRate: number, frame: number): AudioSample {
  const data = new Float32Array(left.length * numberOfChannels);
  data.set(left);
  if (numberOfChannels === 2) data.set(right, left.length);
  return new AudioSample({ data, format: 'f32-planar', numberOfChannels, sampleRate, timestamp: frame / sampleRate });
}
