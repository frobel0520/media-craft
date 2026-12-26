import { useEffect, useRef, useState, type HTMLAttributes } from 'react';
import type { Size } from '../lib/crop-box';
import { formatTimestamp } from '../lib/video-compress';
import type { ComposeFrame } from '../lib/video-compose';

export interface PlayerClip {
  id: number;
  file: File;
  /** 從原本影片的第幾秒開始，用多長。 */
  startSec: number;
  seconds: number;
  volume: number;
  /** 播完從頭再播；只能用在整部影片。 */
  loops?: boolean;
}

interface ClipPlayerProps {
  clips: readonly PlayerClip[];
  /** 輸出的大小；預覽會縮小。 */
  size: Size;
  seconds: number;
  disabled: boolean;
  /** 畫出第 `at` 秒。還沒讀到畫面的影片是 null；`view` 是預覽的大小。 */
  paint: (context: CanvasRenderingContext2D, frames: ReadonlyArray<ComposeFrame | null>, at: number, view: Size) => void;
  /** 每一格的畫法都不同，差一格就不對：換了一格才重畫，並告訴 `paint` 那一格的時間。 */
  byFrame?: boolean;
  canvasProps?: HTMLAttributes<HTMLCanvasElement>;
}

const PREVIEW_SIDE = 960;
/** 停在最後一格時要稍微早一點，剛好在結尾有些瀏覽器會沒有畫面。 */
const LAST_FRAME_SEC = 0.05;

const positionOf = ({ startSec, seconds, loops }: PlayerClip, at: number) => startSec + (loops ? at % seconds : Math.min(at, Math.max(0, seconds - LAST_FRAME_SEC)));

/** 還沒輸出就能同時播放好幾部，由 `paint` 畫成一個畫面。 */
export function ClipPlayer({ clips, size, seconds, disabled, paint: draw, byFrame = false, canvasProps }: ClipPlayerProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const videos = useRef(new Map<number, HTMLVideoElement>());
  /** 目前顯示的那一格的時間；瀏覽器不會通知時沒有。 */
  const shown = useRef(new Map<number, number>());
  const [playing, setPlaying] = useState(false);
  const [wanted, setTime] = useState(0);
  const [unplayable, setUnplayable] = useState<ReadonlySet<number>>(new Set());
  const time = Math.min(wanted, seconds);
  const scale = Math.min(1, PREVIEW_SIDE / Math.max(size.width, size.height));
  const [width, height] = [Math.round(size.width * scale), Math.round(size.height * scale)];

  function paint(at: number) {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    context.resetTransform();
    draw(context, clips.map(({ id }) => {
      const video = videos.current.get(id);
      if (!video || video.readyState < 2 || !video.videoWidth) return null;
      return { width: video.videoWidth, height: video.videoHeight, seconds: shown.current.get(id) ?? video.currentTime, draw: (target, ...box) => target.drawImage(video, ...box) };
    }), at, { width, height });
  }
  // 事件與計時器用的都是最新的設定。
  const latest = useRef({ paint, clips, time });
  latest.current = { paint, clips, time };

  const seekAll = (at: number) => {
    for (const clip of latest.current.clips) {
      const video = videos.current.get(clip.id);
      if (video) video.currentTime = positionOf(clip, at);
    }
  };
  const ranges = clips.map(({ id, startSec, seconds: length }) => `${id}:${startSec}:${length}`).join(' ');

  useEffect(() => {
    if (disabled) setPlaying(false);
  }, [disabled]);
  // 剪了頭尾或換了順序，畫面要跟著換。
  useEffect(() => seekAll(latest.current.time), [ranges]);
  useEffect(() => {
    if (!byFrame || !playing || !shown.current.size) latest.current.paint(latest.current.time);
  });

  useEffect(() => {
    if (!playing) return;
    const { clips: played } = latest.current;
    const from = latest.current.time;
    seekAll(from);
    // 照最長的那部計時，畫面與聲音才會對得上；它播不了時用時鐘。
    const lead = played.filter(({ loops }) => !loops).reduce((longest, clip) => (clip.seconds > longest.seconds ? clip : longest));
    const leader = videos.current.get(lead.id);
    for (const { id, seconds: length, volume, loops = false } of played) {
      const video = videos.current.get(id);
      if (!video || (from >= length && !loops)) continue;
      video.loop = loops;
      video.muted = volume === 0;
      video.volume = Math.min(1, volume);
      video.play().catch(() => undefined);
    }
    const began = performance.now();
    let frame = requestAnimationFrame(function next() {
      const at = leader && !leader.error && leader.readyState > 0 ? leader.currentTime - lead.startSec : from + (performance.now() - began) / 1000;
      for (const { id, seconds: length, loops } of played) {
        if (!loops && at >= length - LAST_FRAME_SEC / 2) videos.current.get(id)?.pause();
      }
      const done = at >= seconds - LAST_FRAME_SEC / 2 || leader?.ended;
      setTime(done ? seconds : Math.max(0, at));
      if (done) setPlaying(false);
      else frame = requestAnimationFrame(next);
    });
    return () => {
      cancelAnimationFrame(frame);
      for (const video of videos.current.values()) video.pause();
    };
  }, [playing, seconds, ranges]);

  return (
    <div className="slide-preview">
      <canvas ref={canvas} width={width} height={height} role="img" aria-label="影片預覽" {...canvasProps} />
      {clips.map(({ id, file }) => (
        <SourceVideo key={id} file={file} onFrame={() => latest.current.paint(latest.current.time)}
          onShown={byFrame ? (at) => {
            shown.current.set(id, at);
            latest.current.paint(latest.current.time);
          } : undefined}
          onReady={(video) => {
            const clip = latest.current.clips.find((each) => each.id === id);
            if (clip) video.currentTime = positionOf(clip, latest.current.time);
          }}
          onError={() => setUnplayable((previous) => new Set([...previous, id]))}
          register={(video) => {
            if (video) videos.current.set(id, video);
            else videos.current.delete(id);
          }} />
      ))}
      <div className="video-seek">
        <button type="button" className="btn btn--secondary btn--compact" disabled={disabled} onClick={() => {
          if (!playing && time >= seconds) {
            setTime(0);
            latest.current.time = 0;
          }
          setPlaying(!playing);
        }}>{playing ? '暫停' : '播放'}</button>
        <input type="range" min={0} max={seconds} step={0.01} value={time} disabled={disabled} aria-label="播放位置" aria-valuetext={formatTimestamp(time)}
          onChange={(event) => {
            const at = Number(event.currentTarget.value);
            setPlaying(false);
            setTime(at);
            seekAll(at);
          }} />
        <span className="muted">{formatTimestamp(time)}／{formatTimestamp(seconds)}</span>
      </div>
      {clips.filter(({ id }) => unplayable.has(id)).map(({ id, file }) => (
        <p key={id} role="status" className="muted">這個瀏覽器無法預覽 {file.name}，仍然可以輸出。</p>
      ))}
    </div>
  );
}

/** 看不見的播放器，畫面由畫布顯示。 */
function SourceVideo({ file, register, onReady, onFrame, onShown, onError }: {
  file: File; register: (video: HTMLVideoElement | null) => void; onReady: (video: HTMLVideoElement) => void; onFrame: () => void;
  /** 每換一格就告知那一格的時間。 */
  onShown?: (seconds: number) => void; onError: () => void;
}) {
  const [url, setUrl] = useState<string>();
  const element = useRef<HTMLVideoElement | null>(null);
  const tell = useRef(onShown);
  tell.current = onShown;
  useEffect(() => {
    const video = element.current;
    if (!tell.current || !video?.requestVideoFrameCallback) return;
    let request = video.requestVideoFrameCallback(function next(_, { mediaTime }) {
      request = video.requestVideoFrameCallback(next);
      tell.current?.(mediaTime);
    });
    return () => video.cancelVideoFrameCallback(request);
  }, []);
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return (
    <video ref={(video) => {
      element.current = video;
      register(video);
    }} className="layout-source" src={url} playsInline muted preload="auto" aria-hidden="true" tabIndex={-1}
      onLoadedMetadata={({ currentTarget }) => (currentTarget.videoWidth ? onReady(currentTarget) : onError())}
      onLoadedData={onFrame} onSeeked={onFrame} onError={onError} />
  );
}
