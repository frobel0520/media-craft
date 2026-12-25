import { useEffect, useRef, useState } from 'react';
import { formatTimestamp } from '../lib/video-compress';
import { paintLayout } from '../lib/video-layout-draw';
import type { LayoutPlan } from '../lib/video-layout-plan';

export interface PreviewClip {
  id: number;
  file: File;
  /** 從原本影片的第幾秒開始，用多長。 */
  startSec: number;
  seconds: number;
  label: string;
  volume: number;
}

interface LayoutPreviewProps {
  clips: readonly PreviewClip[];
  plan: LayoutPlan;
  background: string;
  seconds: number;
  hidesEnded: boolean;
  disabled: boolean;
}

const PREVIEW_SIDE = 960;
/** 停在最後一格時要稍微早一點，剛好在結尾有些瀏覽器會沒有畫面。 */
const LAST_FRAME_SEC = 0.05;

/** 還沒輸出就能同時播放好幾部，畫面和輸出用同一套程式畫。 */
export function LayoutPreview({ clips, plan, background, seconds, hidesEnded, disabled }: LayoutPreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const videos = useRef(new Map<number, HTMLVideoElement>());
  const [playing, setPlaying] = useState(false);
  const [wanted, setTime] = useState(0);
  const [unplayable, setUnplayable] = useState<ReadonlySet<number>>(new Set());
  const time = Math.min(wanted, seconds);
  const scale = Math.min(1, PREVIEW_SIDE / Math.max(plan.width, plan.height));
  const [width, height] = [Math.round(plan.width * scale), Math.round(plan.height * scale)];

  function paint(at: number) {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    context.setTransform(width / plan.width, 0, 0, height / plan.height, 0, 0);
    paintLayout(context, plan, clips.map(({ id, label, seconds: length }, index) => {
      const video = videos.current.get(id);
      const shown = video && video.readyState >= 2 && video.videoWidth > 0 && !(hidesEnded && index > 0 && at >= length);
      return {
        size: shown ? { width: video.videoWidth, height: video.videoHeight } : null,
        draw: (target, box) => target.drawImage(video!, box.x, box.y, box.width, box.height),
        label,
      };
    }), background);
  }
  // 事件與計時器用的都是最新的設定。
  const latest = useRef({ paint, clips, time });
  latest.current = { paint, clips, time };

  const seekAll = (at: number) => {
    for (const { id, startSec, seconds: length } of latest.current.clips) {
      const video = videos.current.get(id);
      if (video) video.currentTime = startSec + Math.min(at, Math.max(0, length - LAST_FRAME_SEC));
    }
  };
  const ranges = clips.map(({ id, startSec, seconds: length }) => `${id}:${startSec}:${length}`).join(' ');

  useEffect(() => {
    if (disabled) setPlaying(false);
  }, [disabled]);
  // 剪了頭尾或換了順序，畫面要跟著換。
  useEffect(() => seekAll(latest.current.time), [ranges]);
  useEffect(() => latest.current.paint(latest.current.time));

  useEffect(() => {
    if (!playing) return;
    const { clips: played } = latest.current;
    const from = latest.current.time;
    seekAll(from);
    // 照最長的那部計時，畫面與聲音才會對得上；它播不了時用時鐘。
    const lead = played.reduce((longest, clip) => (clip.seconds > longest.seconds ? clip : longest));
    const leader = videos.current.get(lead.id);
    for (const { id, seconds: length, volume } of played) {
      const video = videos.current.get(id);
      if (!video || from >= length) continue;
      video.muted = volume === 0;
      video.volume = Math.min(1, volume);
      video.play().catch(() => undefined);
    }
    const began = performance.now();
    let frame = requestAnimationFrame(function next() {
      const at = leader && !leader.error && leader.readyState > 0 ? leader.currentTime - lead.startSec : from + (performance.now() - began) / 1000;
      for (const { id, seconds: length } of played) {
        if (at >= length - LAST_FRAME_SEC / 2) videos.current.get(id)?.pause();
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
      <canvas ref={canvas} width={width} height={height} role="img" aria-label="影片預覽" />
      {clips.map(({ id, file }) => (
        <SourceVideo key={id} file={file} onFrame={() => latest.current.paint(latest.current.time)}
          onReady={(video) => {
            const clip = latest.current.clips.find((each) => each.id === id);
            video.currentTime = (clip?.startSec ?? 0) + Math.min(latest.current.time, clip?.seconds ?? 0);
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
function SourceVideo({ file, register, onReady, onFrame, onError }: {
  file: File; register: (video: HTMLVideoElement | null) => void; onReady: (video: HTMLVideoElement) => void; onFrame: () => void; onError: () => void;
}) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return (
    <video ref={register} className="layout-source" src={url} playsInline muted preload="auto" aria-hidden="true" tabIndex={-1}
      onLoadedMetadata={({ currentTarget }) => (currentTarget.videoWidth ? onReady(currentTarget) : onError())}
      onLoadedData={onFrame} onSeeked={onFrame} onError={onError} />
  );
}
