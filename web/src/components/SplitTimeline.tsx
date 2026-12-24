import { useEffect, useRef, type RefObject } from 'react';
import type { SplitPart } from '../lib/media-split-plan';
import { Filmstrip } from './Filmstrip';

interface SplitTimelineProps {
  /** 有畫面的影片才給，用來畫出各個時間的畫面。 */
  film: File | null;
  parts: readonly SplitPart[];
  durationSec: number;
  player: RefObject<HTMLMediaElement | null>;
  /** 播放器的時間比 `parts` 多多少。 */
  offsetSec: number;
}

/** 寬度夠才放得下編號。 */
const MAX_NUMBERS = 12;

/** 時間軸：看得到每一段的範圍與目前播放到哪裡，點一下跳過去。鍵盤操作用播放器本身的控制列。 */
export function SplitTimeline({ film, parts, durationSec, player, offsetSec }: SplitTimelineProps) {
  const head = useRef<HTMLSpanElement>(null);
  const percent = (seconds: number) => `${(Math.min(durationSec, Math.max(0, seconds)) / durationSec) * 100}%`;

  useEffect(() => {
    const media = player.current;
    if (!media) return;
    const follow = () => {
      if (head.current) head.current.style.left = percent(media.currentTime - offsetSec);
    };
    follow();
    const events = ['timeupdate', 'seeking', 'loadedmetadata'];
    for (const name of events) media.addEventListener(name, follow);
    return () => {
      for (const name of events) media.removeEventListener(name, follow);
    };
  });

  return (
    <div className="split-timeline" aria-hidden="true" onClick={(event) => {
      const { left, width } = event.currentTarget.getBoundingClientRect();
      if (player.current) player.current.currentTime = offsetSec + ((event.clientX - left) / width) * durationSec;
    }}>
      {film && <Filmstrip file={film} durationSec={durationSec} />}
      {parts.map(({ startSec, endSec }, index) => (
        <span key={index} className="split-timeline__part" style={{ left: percent(startSec), width: percent(endSec - startSec) }}>
          {parts.length <= MAX_NUMBERS && <b>{index + 1}</b>}
        </span>
      ))}
      <span ref={head} className="split-timeline__head" />
    </div>
  );
}
