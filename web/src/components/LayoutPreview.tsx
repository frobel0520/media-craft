import { paintLayout } from '../lib/video-layout-draw';
import type { LayoutPlan } from '../lib/video-layout-plan';
import { ClipPlayer, type PlayerClip } from './ClipPlayer';

export interface PreviewClip extends PlayerClip {
  label: string;
}

interface LayoutPreviewProps {
  clips: readonly PreviewClip[];
  plan: LayoutPlan;
  background: string;
  seconds: number;
  hidesEnded: boolean;
  disabled: boolean;
}

/** 畫面和輸出用同一套程式畫。 */
export function LayoutPreview({ clips, plan, background, seconds, hidesEnded, disabled }: LayoutPreviewProps) {
  return (
    <ClipPlayer clips={clips} size={plan} seconds={seconds} disabled={disabled} paint={(context, frames, at, view) => {
      context.setTransform(view.width / plan.width, 0, 0, view.height / plan.height, 0, 0);
      paintLayout(context, plan, frames.map((frame, index) => ({
        size: hidesEnded && index > 0 && at >= clips[index]!.seconds ? null : frame,
        draw: (target, box) => frame!.draw(target, box.x, box.y, box.width, box.height),
        label: clips[index]!.label,
      })), background);
    }} />
  );
}
