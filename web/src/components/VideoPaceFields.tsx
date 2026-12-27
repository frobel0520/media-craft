import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { type PacedSpan, type Span, type Timeline } from '../lib/cuts';
import { MAX_SOUND_SPEED, VIDEO_SPEED_PRESETS } from '../lib/video-compress';
import { MIN_CLIP_SEC, type ClipTrim } from '../lib/video-merge-plan';
import { RangeEdges, VIDEO_TIMELINE } from './ClipRangeFields';

/** 只有一段時多半是要看清楚，所以有更慢的；太快的沒有意義，那麼長的影片用縮時。 */
export const PART_SPEEDS = [
  { label: '0.125x（最慢）', value: 0.125 },
  { label: '0.25x', value: 0.25 },
  { label: '0.5x（慢動作）', value: 0.5 },
  { label: '0.75x', value: 0.75 },
  { label: '1x（原速）', value: 1 },
  { label: '1.25x', value: 1.25 },
  { label: '1.5x', value: 1.5 },
  { label: '2x（快轉）', value: 2 },
  { label: '4x', value: 4 },
  { label: '8x', value: 8 },
  { label: '16x', value: 16 },
] as const;

export const MAX_PARTS = 20;
/** 新加的一段先給這麼長。 */
const FIRST_SEC = 2;
/** 播放器最慢與最快能播多少。 */
const PLAYER_RATES = [0.0625, 16] as const;

interface PacePart extends Required<PacedSpan> {
  id: number;
}

/** 整部的速度，加上速度不一樣的幾段。 */
export function useVideoPace() {
  const [speed, setSpeed] = useState(1);
  const [parts, setParts] = useState<PacePart[]>([]);
  const nextId = useRef(0);
  return {
    speed, setSpeed, parts,
    /** 影響結果的設定。 */
    key: useMemo(() => [speed, parts.map(({ startSec, endSec, speed: own }) => [startSec, endSec, own])], [speed, parts]),
    /** 從 `at` 開始加一段；剩下不多時往前挪。 */
    add(at: number, durationSec: number) {
      const total = Math.floor(durationSec * 100) / 100;
      const length = Math.min(FIRST_SEC, total);
      // 目前的畫面已經在某一段裡，就接在它後面。
      const inside = parts.find(({ startSec, endSec }) => at >= startSec && at < endSec);
      const startSec = Number(Math.max(0, Math.min(inside?.endSec ?? at, total - length)).toFixed(2));
      setParts([...parts, { id: ++nextId.current, startSec, endSec: Number((startSec + length).toFixed(2)), speed: parts.at(-1)?.speed ?? 0.5 }]);
    },
    change: (id: number, patch: Partial<PacedSpan>) => setParts((before) => before.map((part) => (part.id === id ? { ...part, ...patch } : part))),
    remove: (id: number) => setParts((before) => before.filter((part) => part.id !== id)),
    reset: () => setParts([]),
  };
}

type VideoPace = ReturnType<typeof useVideoPace>;

/** 收合時的說明。 */
export function describePace({ speed, parts }: Pick<VideoPace, 'speed' | 'parts'>): string {
  const rest = speed === 1 ? '原速' : `${speed}x`;
  if (parts.length === 0) return rest;
  return `${parts.length === 1 ? `有一段 ${parts[0]!.speed}x` : `${parts.length} 段不同`}，其他${rest}`;
}

/** 重疊的兩段，回傳是第幾段（從 1 算）。 */
function overlapping(parts: readonly PacePart[]): [first: number, second: number] | null {
  for (let second = 1; second < parts.length; second++) {
    const first = parts.findIndex(({ startSec, endSec }, index) => index < second && startSec < parts[second]!.endSec && endSec > parts[second]!.startSec);
    if (first >= 0) return [first + 1, second + 1];
  }
  return null;
}

interface VideoPaceFieldsProps {
  id: string;
  videoPace: VideoPace;
  player: RefObject<HTMLVideoElement | null>;
  durationSec: number;
  /** 影片保留的各段。 */
  kept: readonly Span[];
  /** 完成後多長，例如「12.3 秒」。 */
  outputLength: string;
  /** 輸出有沒有聲音可以保留。 */
  hasSound: boolean;
  /** 這個瀏覽器要邊播邊錄。 */
  isRealtime: boolean;
  disabled: boolean;
}

export function VideoPaceFields({ id, videoPace, player, durationSec, kept, outputLength, hasSound, isRealtime, disabled }: VideoPaceFieldsProps) {
  const { speed, setSpeed, parts } = videoPace;
  const overlap = overlapping(parts);
  const tooFast = parts.length === 0 ? speed > MAX_SOUND_SPEED : speed > MAX_SOUND_SPEED || parts.some((part) => part.speed > MAX_SOUND_SPEED);
  const isCut = ({ startSec, endSec }: Span) => !kept.some((span) => startSec < span.endSec && endSec > span.startSec);
  const add = () => videoPace.add(player.current?.currentTime ?? 0, durationSec);

  return (
    <div className="video-pace">
      <div className="controls-grid">
        <div className="field">
          <label htmlFor={`${id}-speed`} className="field__label">{parts.length > 0 ? '其他部分的速度' : '播放速度'}</label>
          <select id={`${id}-speed`} className="field__input" value={speed} disabled={disabled} onChange={(event) => setSpeed(Number(event.currentTarget.value))}>
            {VIDEO_SPEED_PRESETS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
          {isRealtime && speed !== 1 && speed <= MAX_SOUND_SPEED && parts.length === 0 && (
            <span className="field__hint">這個瀏覽器要邊播放邊錄製，處理時間約等於輸出長度；處理時請保持此分頁開啟。</span>
          )}
        </div>
      </div>
      {parts.map((part, index) => (
        <fieldset key={part.id} className="pace-part">
          <legend className="field__label">第 {index + 1} 段</legend>
          <RangeEdges id={`${id}-part-${part.id}`} range={part} shortestSec={MIN_CLIP_SEC} player={player} durationSec={durationSec} disabled={disabled}
            words={{ start: '開始秒數', end: '結束秒數', fromHere: '從目前畫面開始', toHere: '到目前畫面結束' }}
            onChange={({ startSec, endSec }: ClipTrim) => videoPace.change(part.id, { startSec, endSec })} />
          <div className="pace-part__speed">
            <label className="field">
              <span className="field__label">這段的速度</span>
              <select className="field__input" value={part.speed} disabled={disabled} onChange={(event) => videoPace.change(part.id, { speed: Number(event.currentTarget.value) })}>
                {PART_SPEEDS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <button type="button" className="btn btn--secondary" disabled={disabled} aria-label={`刪除第 ${index + 1} 段`} onClick={() => videoPace.remove(part.id)}>刪除</button>
          </div>
          {isCut(part) && <p className="alert alert--note" role="status">這段時間{VIDEO_TIMELINE.cutAway}</p>}
        </fieldset>
      ))}
      <div className="transform-toolbar">
        <button type="button" className="btn btn--secondary" disabled={disabled || parts.length >= MAX_PARTS} onClick={add}>
          {parts.length > 0 ? '再加一段' : '只有一段變慢或加快'}
        </button>
      </div>
      {(speed !== 1 || parts.length > 0) && (
        <p className="field__hint">
          完成後約 {outputLength}。
          {hasSound && tooFast && (parts.length > 0 ? `超過 ${MAX_SOUND_SPEED}x 的部分沒有聲音。` : '不保留原本的聲音。')}
          {overlap && `第 ${overlap[0]} 段和第 ${overlap[1]} 段重疊，重疊的部分用第 ${overlap[1]} 段的速度。`}
          {parts.length > 0 && '按播放可以直接看效果。'}
        </p>
      )}
    </div>
  );
}

/** 預覽照各段的速度播。只在有設定幾段時才動播放器的速度，不蓋掉使用者自己選的。 */
export function usePacePreview(player: RefObject<HTMLVideoElement | null>, timeline: Timeline) {
  useEffect(() => {
    const video = player.current;
    if (!video || !timeline.isPaced) return;
    let request = 0;
    const check = () => {
      const { currentTime } = video;
      const speed = timeline.pieces.filter(({ startSec }) => startSec <= currentTime).at(-1)?.speed ?? 1;
      const rate = Math.min(PLAYER_RATES[1], Math.max(PLAYER_RATES[0], speed));
      if (video.playbackRate !== rate) video.playbackRate = rate;
      request = requestAnimationFrame(check);
    };
    const stop = () => cancelAnimationFrame(request);
    const start = () => {
      stop();
      check();
    };
    video.addEventListener('play', start);
    video.addEventListener('pause', stop);
    if (!video.paused) start();
    return () => {
      stop();
      video.removeEventListener('play', start);
      video.removeEventListener('pause', stop);
      video.playbackRate = 1;
    };
  }, [player, timeline]);
}
