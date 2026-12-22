import { useMemo, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { computePeaks, formatTime, waveformPath } from '../lib/waveform';

interface WaveformSelectorProps {
  source: AudioBuffer;
  start: number;
  end: number;
  disabled: boolean;
  onChange: (start: number, end: number) => void;
}

type Edge = 'start' | 'end';

const PEAK_COUNT = 600;
const HANDLE_REACH_PX = 22;
const DRAG_THRESHOLD_PX = 4;
/** 兩個把手至少相隔這麼久，避免選到空的區間。 */
const MIN_SECONDS = 0.01;

export function WaveformSelector({ source, start, end, disabled, onChange }: WaveformSelectorProps) {
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<{ originX: number; anchor: number; edge: Edge | null } | null>(null);
  const path = useMemo(() => waveformPath(computePeaks(source, PEAK_COUNT)), [source]);
  const duration = source.duration;
  const percent = (seconds: number) => `${(Math.min(duration, Math.max(0, seconds)) / duration) * 100}%`;

  const secondsAt = (clientX: number) => {
    const { left, width } = area.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - left) / width)) * duration;
  };

  const moveEdge = (edge: Edge, seconds: number) => {
    if (edge === 'start') onChange(Math.max(0, Math.min(seconds, end - MIN_SECONDS)), end);
    else onChange(start, Math.min(duration, Math.max(seconds, start + MIN_SECONDS)));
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
      onChange(from, Math.max(to, Math.min(duration, from + MIN_SECONDS)));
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
    const step = event.shiftKey ? 1 : 0.1;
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
        <svg viewBox={`0 -1 ${Math.min(PEAK_COUNT, source.length)} 2`} preserveAspectRatio="none" aria-hidden="true">
          <path d={path} />
        </svg>
        <div className="waveform__outside" style={{ left: 0, width: percent(start) }} />
        <div className="waveform__outside" style={{ left: percent(end), right: 0 }} />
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
              aria-valuetext={formatTime(value)}
              aria-disabled={disabled}
              className="waveform__handle"
              style={{ left: percent(value) }}
              onKeyDown={onKeyDown(edge)}
            />
          );
        })}
      </div>
      <div className="waveform-field__times">
        <span>{formatTime(start)}</span>
        <strong>選取 {formatTime(Math.max(0, end - start))}</strong>
        <span>{formatTime(end)}</span>
      </div>
    </div>
  );
}
