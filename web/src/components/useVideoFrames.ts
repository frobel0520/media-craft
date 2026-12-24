import { useEffect, type RefObject } from 'react';
import type { Playhead } from '../lib/playhead';

const EVENTS = ['play', 'pause', 'timeupdate', 'seeking', 'seeked', 'loadeddata'];

/** 跟著預覽的影片重畫蓋在上面的內容：播放時每一格都畫，暫停或拖曳時換了位置才畫。`draw` 要用 useCallback 包好。 */
export function useVideoFrames(player: RefObject<Playhead | null>, draw: (player: Playhead) => void): void {
  useEffect(() => {
    const video = player.current;
    if (!video) return;
    let timer = 0;
    const follow = () => {
      cancelAnimationFrame(timer);
      draw(video);
      if (!video.paused) timer = requestAnimationFrame(follow);
    };
    follow();
    for (const name of EVENTS) video.addEventListener(name, follow);
    return () => {
      cancelAnimationFrame(timer);
      for (const name of EVENTS) video.removeEventListener(name, follow);
    };
  }, [player, draw]);
}
