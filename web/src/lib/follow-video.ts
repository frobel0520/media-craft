import { VideoSampleSink } from 'mediabunny';
import type { Size } from './crop-box';
import { patchReader, type FollowFrame } from './follow-path';
import { openVideo } from './video-fast';

/** 每秒超過 60 格的慢動作影片，不必每一格都看。 */
const SHORTEST_STEP_SEC = 1 / 61;
/** 連續算這麼久就讓畫面更新一次。 */
const BREATH_MS = 40;

/** 影片從 `fromSec` 那一格到 `toSec` 的每一格。`size` 是播放器回報的畫面大小。 */
export async function* videoFrames(file: File, size: Size, fromSec: number, toSec: number): AsyncGenerator<FollowFrame> {
  const input = openVideo(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw new Error('這個瀏覽器不能一格一格讀這部影片，沒辦法自動跟著移動。可以用「從目前畫面起換位置」自己換。');
    const context = new OffscreenCanvas(8, 8).getContext('2d', { willReadFrequently: true })!;
    let [last, rested] = [-Infinity, performance.now()];
    for await (const sample of new VideoSampleSink(track).samples(fromSec, toSec)) {
      try {
        if (sample.timestamp - last < SHORTEST_STEP_SEC) continue;
        last = sample.timestamp;
        yield { atSec: sample.timestamp, read: patchReader(context, (to) => sample.draw(to, 0, 0, size.width, size.height)) };
      } finally {
        sample.close();
      }
      if (performance.now() - rested > BREATH_MS) {
        await new Promise((resolve) => { setTimeout(resolve); });
        rested = performance.now();
      }
    }
  } finally {
    input.dispose();
  }
}
