import { useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import type { VideoMusic } from '../lib/music-track';
import { SlidePainter, type Slide, type SlideLook } from '../lib/slideshow-draw';
import { formatTimestamp } from '../lib/video-compress';
import { playMusic } from './VideoMusicFields';

interface SlidePreviewProps {
  slides: readonly Slide[];
  look: SlideLook;
  width: number;
  height: number;
  music: VideoMusic | null;
  disabled: boolean;
}

const PREVIEW_SIDE = 960;

/** 還沒輸出就能播放：畫面和輸出用同一套程式畫，只是比較小。 */
export function SlidePreview({ slides, look, width, height, music, disabled }: SlidePreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const audio = useRef<AudioContext | null>(null);
  const [playing, setPlaying] = useState(false);
  const [wanted, setTime] = useState(0);
  const [error, setError] = useState('');
  const shrink = PREVIEW_SIDE / Math.max(width, height);
  const [shownWidth, shownHeight] = [Math.round(width * shrink), Math.round(height * shrink)];
  const painter = useMemo(() => new SlidePainter(slides, look, shownWidth, shownHeight), [slides, look, shownWidth, shownHeight]);
  const { totalSec } = painter;
  const time = Math.min(wanted, totalSec);
  const from = useRef(0);
  from.current = time;

  useEffect(() => () => void audio.current?.close(), []);
  useEffect(() => {
    if (disabled) setPlaying(false);
  }, [disabled]);

  useEffect(() => {
    let active = true;
    const draw = () => {
      const context = canvas.current?.getContext('2d');
      if (!active || !context) return;
      setError('');
      painter.draw(context, time);
    };
    const waiting = painter.prepare(time);
    if (waiting) waiting.then(draw, (failure) => active && setError(errorMessage(failure, '無法顯示預覽')));
    else draw();
    return () => {
      active = false;
    };
  }, [painter, time]);

  useEffect(() => {
    if (!playing) return;
    const startSec = from.current;
    const stopMusic = music && playMusic((audio.current ??= new AudioContext()), music, startSec, totalSec - startSec);
    const began = performance.now();
    let frame = requestAnimationFrame(function next() {
      const at = startSec + (performance.now() - began) / 1000;
      setTime(Math.min(at, totalSec));
      if (at < totalSec) frame = requestAnimationFrame(next);
      else setPlaying(false);
    });
    return () => {
      cancelAnimationFrame(frame);
      stopMusic?.();
    };
  }, [playing, painter, music, totalSec]);

  return (
    <div className="slide-preview">
      <canvas ref={canvas} width={shownWidth} height={shownHeight} role="img" aria-label="影片預覽" />
      <div className="video-seek">
        <button type="button" className="btn btn--secondary btn--compact" disabled={disabled} onClick={() => {
          if (!playing && time >= totalSec) setTime(0);
          from.current = time >= totalSec ? 0 : time;
          setPlaying(!playing);
        }}>{playing ? '暫停' : '播放'}</button>
        <input type="range" min={0} max={totalSec} step={0.01} value={time} disabled={disabled} aria-label="播放位置" aria-valuetext={formatTimestamp(time)}
          onChange={(event) => {
            setPlaying(false);
            setTime(Number(event.currentTarget.value));
          }} />
        <span className="muted">{formatTimestamp(time)}／{formatTimestamp(totalSec)}</span>
      </div>
      {error && <p role="alert" className="alert alert--error">{error}</p>}
    </div>
  );
}
