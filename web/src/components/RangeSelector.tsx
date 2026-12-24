import { useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { keptSpans, Timeline, type Span } from '../lib/cuts';
import { formatTime } from '../lib/waveform';

interface RangeSelectorProps {
  duration: number;
  start: number;
  end: number;
  /** 兩個把手至少相隔這麼久，避免選到空的區間。 */
  minSeconds: number;
  /** 選取範圍裡剪掉的部分。 */
  cuts?: readonly Span[];
  /** 方向鍵一次移動多少；按住 Shift 時用 large。 */
  steps?: { small: number; large: number };
  /** 不是以時間選取時，兩端與中間的說明。 */
  words?: { start: string; selected: string; end: string };
  disabled?: boolean;
  /** 顯示在後面的內容，例如波形或影片畫面。 */
  children: ReactNode;
  onChange: (start: number, end: number) => void;
}

type Edge = 'start' | 'end';

const HANDLE_REACH_PX = 22;
const DRAG_THRESHOLD_PX = 4;
const NO_CUTS: readonly Span[] = [];
const TIME_STEPS = { small: 0.1, large: 1 };

/** 在時間軸上選一段：拖曳兩端、拖出新的範圍、點一下移動較近的一端，或用方向鍵。 */
export function RangeSelector({ duration, start, end, minSeconds, cuts = NO_CUTS, steps = TIME_STEPS, words, disabled = false, children, onChange }: RangeSelectorProps) {
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<{ originX: number; anchor: number; edge: Edge | null } | null>(null);
  const selected = Math.max(0, end - start);
  const left = new Timeline(keptSpans({ startSec: start, endSec: end }, cuts)).length;
  const said = words ?? {
    start: formatTime(start), end: formatTime(end), selected: `選取 ${formatTime(selected)}${left < selected - 0.01 ? `，剪掉後 ${formatTime(left)}` : ''}`,
  };
  const percent = (seconds: number) => `${(Math.min(duration, Math.max(0, seconds)) / duration) * 100}%`;

  const secondsAt = (clientX: number) => {
    const { left, width } = area.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - left) / width)) * duration;
  };

  const moveEdge = (edge: Edge, seconds: number) => {
    if (edge === 'start') onChange(Math.max(0, Math.min(seconds, end - minSeconds)), end);
    else onChange(start, Math.min(duration, Math.max(seconds, start + minSeconds)));
  };

  const nearestEdge = (seconds: number): Edge => (Math.abs(seconds - start) <= Math.abs(seconds - end) ? 'start' : 'end');

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) return;
    const seconds = secondsAt(event.clientX);
    const edge = nearestEdge(seconds);
    const { width } = area.current!.getBoundingClientRect();
    const gap = (Math.abs(seconds - (edge === 'start' ? start : end)) / duration) * width;
    drag.current = { originX: event.clientX, anchor: seconds, edge: gap <= HANDLE_REACH_PX ? edge : null };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current) return;
    const seconds = secondsAt(event.clientX);
    if (current.edge) {
      moveEdge(current.edge, seconds);
    } else if (Math.abs(event.clientX - current.originX) >= DRAG_THRESHOLD_PX) {
      const [from, to] = seconds < current.anchor ? [seconds, current.anchor] : [current.anchor, seconds];
      onChange(from, Math.max(to, Math.min(duration, from + minSeconds)));
    }
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    drag.current = null;
    // 只點一下：把離得近的那一端移過來。
    if (current && !current.edge && Math.abs(event.clientX - current.originX) < DRAG_THRESHOLD_PX) {
      moveEdge(nearestEdge(current.anchor), current.anchor);
    }
  };

  const onKeyDown = (edge: Edge) => (event: KeyboardEvent) => {
    if (disabled) return;
    const value = edge === 'start' ? start : end;
    const step = event.shiftKey ? steps.large : steps.small;
    const next = {
      ArrowLeft: value - step,
      ArrowDown: value - step,
      ArrowRight: value + step,
      ArrowUp: value + step,
      Home: 0,
      End: duration,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    moveEdge(edge, next);
  };

  return (
    <div className="waveform-field">
      <div
        ref={area}
        className={`waveform ${disabled ? 'waveform--disabled' : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          drag.current = null;
        }}
      >
        {children}
        <div className="waveform__outside" style={{ left: 0, width: percent(start) }} />
        <div className="waveform__outside" style={{ left: percent(end), right: 0 }} />
        {cuts.map(({ startSec, endSec }) => (
          <div key={startSec} className="waveform__cut" style={{ left: percent(startSec), width: percent(endSec - startSec) }} />
        ))}
        {(['start', 'end'] as const).map((edge) => {
          const value = edge === 'start' ? start : end;
          return (
            <div
              key={edge}
              role="slider"
              tabIndex={disabled ? -1 : 0}
              aria-label={edge === 'start' ? '開始位置' : '結束位置'}
              aria-valuemin={edge === 'start' ? 0 : Number(start.toFixed(3))}
              aria-valuemax={Number((edge === 'start' ? end : duration).toFixed(3))}
              aria-valuenow={Number(value.toFixed(3))}
              aria-valuetext={said[edge]}
              aria-disabled={disabled}
              className="waveform__handle"
              style={{ left: percent(value) }}
              onKeyDown={onKeyDown(edge)}
            />
          );
        })}
      </div>
      <div className="waveform-field__times">
        <span>{said.start}</span>
        <strong>{said.selected}</strong>
        <span>{said.end}</span>
      </div>
    </div>
  );
}
