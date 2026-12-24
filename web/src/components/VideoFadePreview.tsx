import { useCallback, useRef, type RefObject } from 'react';
import type { Box, Size } from '../lib/crop-box';
import type { Timeline } from '../lib/cuts';
import type { Playhead } from '../lib/playhead';
import { fadeLevel, type VideoFade } from '../lib/video-fade';
import { boxStyle } from './AdjustableBox';
import { useVideoFrames } from './useVideoFrames';

/** 蓋在預覽最上面，播放時跟著淡入淡出。停下來時不蓋，其他設定才看得到畫面。 */
export function VideoFadePreview({ fade, area, frame, timeline, speed, player }: {
  fade: VideoFade;
  /** 輸出的範圍。 */
  area: Box;
  frame: Size;
  timeline: Timeline;
  speed: number;
  player: RefObject<Playhead | null>;
}) {
  const cover = useRef<HTMLDivElement>(null);
  useVideoFrames(player, useCallback(({ currentTime, paused }) => {
    const level = paused ? 1 : fadeLevel(fade, timeline.toOutput(currentTime) / speed, timeline.length / speed);
    cover.current!.style.opacity = String(1 - level);
  }, [fade, timeline, speed]));
  // 多蓋 1 px：縮放後的邊緣才不會露出一條線。
  return <div ref={cover} className="video-mark" aria-hidden="true" style={{ ...boxStyle(area, frame), background: fade.color, boxShadow: `0 0 0 1px ${fade.color}` }} />;
}
