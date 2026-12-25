import { type VideoSample, VideoSampleSink } from 'mediabunny';
import type { OpenClip } from './video-merge';

/** 依時間往前走，隨時拿得到「現在該顯示哪一格」。 */
export class FrameReader {
  private current: VideoSample | null = null;
  private next: VideoSample | null = null;
  private readonly samples: AsyncGenerator<VideoSample, void, unknown>;

  constructor(private readonly clip: OpenClip) {
    this.samples = new VideoSampleSink(clip.video).samples(clip.start, clip.end);
  }

  async start() {
    this.current = (await this.samples.next()).value ?? null;
    if (!this.current) throw new Error('讀不到影片的畫面');
    this.next = (await this.samples.next()).value ?? null;
  }

  /** `seconds` 從這部的開頭算起；`tolerance` 內的下一格也算，時間差一點點才不會重複或跳過。 */
  async at(seconds: number, tolerance: number): Promise<VideoSample> {
    while (this.next && this.next.timestamp - this.clip.start <= seconds + tolerance) {
      this.current!.close();
      this.current = this.next;
      this.next = (await this.samples.next()).value ?? null;
    }
    return this.current!;
  }

  async stop() {
    this.current?.close();
    this.next?.close();
    this.current = this.next = null;
    await this.samples.return();
  }
}
