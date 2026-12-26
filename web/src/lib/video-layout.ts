import { composeVideos, type ComposeClip, type ComposeRequest } from './video-compose';
import { paintLayout } from './video-layout-draw';
import { layoutSeconds, type LayoutEnding, type LayoutPlan } from './video-layout-plan';
import type { VideoRunResult } from './video-runner';

export interface LayoutClip extends ComposeClip {
  label: string;
}

export interface LayoutRequest extends Pick<ComposeRequest, 'formatId' | 'quality' | 'onProgress' | 'registerAbort'> {
  clips: readonly LayoutClip[];
  plan: LayoutPlan;
  background: string;
  ending: LayoutEnding;
  /** 小畫面播完後收起來；其他排法停在最後一格。 */
  hidesEnded: boolean;
}

/** 好幾部影片同時播放，畫在同一個畫面，聲音混在一起。取消時回傳 null。 */
export function layoutVideos({ plan, background, ending, hidesEnded, ...request }: LayoutRequest): Promise<VideoRunResult | null> {
  return composeVideos({
    ...request,
    size: plan,
    suffix: '-combined',
    secondsOf: (lengths) => layoutSeconds(lengths, ending),
    paint: (context, frames, at, lengths) => paintLayout(context, plan, frames.map((frame, index) => ({
      size: hidesEnded && index > 0 && at >= lengths[index]! ? null : frame,
      draw: (_, box) => frame.draw(context, box.x, box.y, box.width, box.height),
      label: request.clips[index]!.label,
    })), background),
  });
}
