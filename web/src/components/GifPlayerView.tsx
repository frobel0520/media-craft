import { useCallback, useEffect, useRef, useSyncExternalStore, type CSSProperties } from 'react';
import type { GifPlayer } from '../lib/gif-player';
import { formatTimestamp } from '../lib/video-compress';

const EVENTS = ['timeupdate', 'play', 'pause'];

function useGifPlayer(player: GifPlayer): { index: number; paused: boolean } {
  const subscribe = useCallback((update: () => void) => {
    for (const name of EVENTS) player.addEventListener(name, update);
    return () => {
      for (const name of EVENTS) player.removeEventListener(name, update);
    };
  }, [player]);
  return { index: useSyncExternalStore(subscribe, () => player.index), paused: useSyncExternalStore(subscribe, () => player.paused) };
}

/** 目前這一格的畫面。`covered`：打碼的預覽會畫出整格，這裡就不顯示。 */
export function GifCanvas({ player, covered, style }: { player: GifPlayer; covered: boolean; style: CSSProperties | undefined }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { index } = useGifPlayer(player);
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    const { picture } = player;
    const { width, height } = picture;
    if (context.canvas.width !== width || context.canvas.height !== height) Object.assign(context.canvas, { width, height });
    context.clearRect(0, 0, width, height);
    context.drawImage(picture, 0, 0);
  }, [player, index]);
  return <canvas ref={canvas} role="img" aria-label="原始 GIF" style={{ ...style, opacity: covered ? 0 : 1 }} />;
}

/** 播放、暫停與選擇某一格。 */
export function GifSeek({ player }: { player: GifPlayer }) {
  const { index, paused } = useGifPlayer(player);
  const count = player.frames.length;
  const place = `第 ${index + 1}／${count} 格`;
  return (
    <div className="video-seek">
      <button type="button" className="btn btn--secondary btn--compact" disabled={count < 2} onClick={() => (paused ? player.play() : player.pause())}>
        {paused ? '播放' : '暫停'}
      </button>
      <input type="range" min={0} max={count - 1} value={index} disabled={count < 2} aria-label="目前的畫面"
        aria-valuetext={`${place}，${formatTimestamp(player.currentTime)}`} onChange={(event) => {
          player.pause();
          player.show(Number(event.currentTarget.value));
        }} />
      <span className="muted">{place}</span>
    </div>
  );
}
