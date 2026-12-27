import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Box, Size } from '../lib/crop-box';
import type { Span, Timeline } from '../lib/cuts';
import type { Playhead } from '../lib/playhead';
import { CLOCK_STYLES, gaugePainter, resolveGauge, type ClockStyle, type GaugeChoice, type VideoBar, type VideoClock } from '../lib/video-gauge';
import type { ClipTrim } from '../lib/video-merge-plan';
import { boxStyle } from './AdjustableBox';
import { ClipRangeFields, VIDEO_TIMELINE } from './ClipRangeFields';
import { ColorField } from './ColorField';
import { Fold } from './Fold';
import { moveRadio } from './ModeSwitch';
import { useVideoFrames } from './useVideoFrames';

const KINDS = [{ id: null, label: '不加' }, { id: 'down', label: '倒數' }, { id: 'up', label: '從 0 開始計時' }] as const;
const EDGES = [{ id: null, label: '不加' }, { id: 'bottom', label: '下方' }, { id: 'top', label: '上方' }] as const;
const POSITIONS: ReadonlyArray<{ id: VideoClock['position']; label: string }> = [
  { id: 'top-left', label: '左上' }, { id: 'top', label: '上方' }, { id: 'top-right', label: '右上' },
  { id: 'left', label: '左側' }, { id: 'center', label: '置中' }, { id: 'right', label: '右側' },
  { id: 'bottom-left', label: '左下' }, { id: 'bottom', label: '下方' }, { id: 'bottom-right', label: '右下' },
];
/** 選「只在一段時間」時先給這麼長，片頭倒數通常夠用。 */
const FIRST_SEC = 5;
const PREVIEW_MAX_SIDE = 1920;

/** 影片上的倒數、計時與進度條。 */
export function useVideoGauge(player: RefObject<Playhead | null>) {
  const [clockOn, setClockOn] = useState(false);
  const [clock, setClock] = useState<VideoClock>({ kind: 'down', style: 'clock', color: '#ffffff', scale: 9, position: 'top-right', backing: true });
  const [range, setRange] = useState<ClipTrim | null>(null);
  const [barOn, setBarOn] = useState(false);
  const [bar, setBar] = useState<VideoBar>({ edge: 'bottom', color: '#1a73e8', thickness: 1.5 });

  const choice = useMemo<GaugeChoice>(() => ({ clock: clockOn ? { ...clock, range } : null, bar: barOn ? bar : null }), [clockOn, clock, range, barOn, bar]);

  return {
    clockOn, clock, range, setRange, barOn, bar, choice,
    on: clockOn || barOn,
    summary: [
      clockOn && `${clock.kind === 'down' ? '倒數' : '計時'}${range ? ` ${Number((range.endSec - range.startSec).toFixed(1))} 秒` : ''}`,
      barOn && `進度條在${bar.edge === 'top' ? '上方' : '下方'}`,
    ].filter(Boolean).join('，') || '沒有加',
    chooseClock(kind: VideoClock['kind'] | null) {
      setClockOn(kind !== null);
      if (kind) setClock((previous) => ({ ...previous, kind }));
    },
    chooseBar(edge: VideoBar['edge'] | null) {
      setBarOn(edge !== null);
      if (edge) setBar((previous) => ({ ...previous, edge }));
    },
    changeClock(patch: Partial<VideoClock>) {
      setClock((previous) => ({ ...previous, ...patch }));
      // 正在調整的東西要看得到：畫面停在沒有數字的地方時，跳到有的地方。
      const video = player.current;
      if (video && range && (video.currentTime < range.startSec || video.currentTime >= range.endSec)) video.currentTime = range.startSec;
    },
    changeBar: (patch: Partial<VideoBar>) => setBar((previous) => ({ ...previous, ...patch })),
  };
}

interface VideoGaugeFieldsProps {
  videoGauge: ReturnType<typeof useVideoGauge>;
  player: RefObject<Playhead | null>;
  durationSec: number;
  /** 影片保留的各段。 */
  kept: readonly Span[];
  speed: number;
  /** 倒著播或重複播放。 */
  arranged: boolean;
  disabled: boolean;
}

export function VideoGaugeFields({ videoGauge, player, durationSec, kept, speed, arranged, disabled }: VideoGaugeFieldsProps) {
  const { clockOn, clock, range, setRange, barOn, bar, chooseClock, chooseBar, changeClock, changeBar } = videoGauge;
  const choices = <T extends string | null>(label: string, options: ReadonlyArray<{ id: T; label: string }>, chosen: T, choose: (id: T) => void) => (
    <div className="field">
      <span className="field__label">{label}</span>
      <div className="transform-toolbar" role="radiogroup" aria-label={label} onKeyDown={moveRadio}>
        {options.map((option) => (
          <button key={option.label} type="button" role="radio" aria-checked={chosen === option.id} tabIndex={chosen === option.id ? 0 : -1} disabled={disabled}
            className={`btn btn--secondary btn--compact ${chosen === option.id ? 'btn--active' : ''}`} onClick={() => choose(option.id)}>
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="video-gauge">
      {choices('時間', KINDS, clockOn ? clock.kind : null, chooseClock)}
      {clockOn && (
        <div>
          <div className="field-grid">
            <label className="field">
              <span className="field__label">寫法</span>
              <select className="field__input" value={clock.style} disabled={disabled} onChange={(event) => changeClock({ style: event.currentTarget.value as ClockStyle })}>
                {CLOCK_STYLES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field__label">位置</span>
              <select className="field__input" value={clock.position} disabled={disabled} onChange={(event) => changeClock({ position: event.currentTarget.value as VideoClock['position'] })}>
                {POSITIONS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field__label">數字大小：短邊的 {clock.scale}%</span>
              <input type="range" min={3} max={40} value={clock.scale} disabled={disabled} onChange={(event) => changeClock({ scale: Number(event.currentTarget.value) })} />
            </label>
          </div>
          <ClipRangeFields id="video-gauge" timeline={VIDEO_TIMELINE} range={range} player={player} durationSec={durationSec} kept={kept} disabled={disabled} onChange={setRange}
            words={{ label: clock.kind === 'down' ? '倒數多久' : '計時多久', start: '開始秒數', end: '結束秒數', fromHere: '從目前畫面開始', toHere: '到目前畫面結束' }}
            initial={(total) => {
              const startSec = Number((kept[0]?.startSec ?? 0).toFixed(2));
              return { startSec, endSec: Number(Math.min(kept[0]?.endSec ?? total, startSec + FIRST_SEC, total).toFixed(2)) };
            }} />
          <div className="fold-list">
            <Fold title="數字的顏色" value={`${clock.color}${clock.backing ? ' · 有深色底' : ''}`}>
              <ColorField id="video-gauge-color" label="顏色" value={clock.color} disabled={disabled} onChange={(color) => changeClock({ color })} />
              <label className="checkbox-row">
                <input type="checkbox" checked={clock.backing} disabled={disabled} onChange={(event) => changeClock({ backing: event.currentTarget.checked })} />
                後面墊深色，畫面很亮也看得清楚
              </label>
            </Fold>
          </div>
        </div>
      )}
      {choices('進度條', EDGES, barOn ? bar.edge : null, chooseBar)}
      {barOn && (
        <div className="field-grid">
          <label className="field">
            <span className="field__label">粗細：短邊的 {bar.thickness}%</span>
            <input type="range" min={0.5} max={6} step={0.5} value={bar.thickness} disabled={disabled} onChange={(event) => changeBar({ thickness: Number(event.currentTarget.value) })} />
          </label>
          <ColorField id="video-gauge-bar" label="進度條顏色" value={bar.color} disabled={disabled} onChange={(color) => changeBar({ color })} />
        </div>
      )}
      {videoGauge.on && (speed !== 1 || arranged) && (
        <p className="field__hint">
          {speed !== 1 && '變速之後，時間照完成的影片計算。'}{arranged && '倒著播或重複播放時，數字與進度條照完成後的順序走，每一次都重新開始。'}
        </p>
      )}
    </div>
  );
}

/** 蓋在預覽上的時間與進度條，位置和輸出的一樣。 */
export function VideoGaugePreview({ choice, area, frame, timeline, speed, player }: {
  choice: GaugeChoice;
  /** 輸出的範圍。 */
  area: Box;
  frame: Size;
  timeline: Timeline;
  speed: number;
  player: RefObject<Playhead | null>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const shrink = Math.min(1, PREVIEW_MAX_SIDE / Math.max(area.width, area.height));
  const [width, height] = [Math.round(area.width * shrink), Math.round(area.height * shrink)];
  const painter = useMemo(() => gaugePainter(resolveGauge(choice, timeline, speed), timeline.length / speed, { width, height }), [choice, timeline, speed, width, height]);
  const drawn = useRef('');
  useEffect(() => {
    drawn.current = '';
  }, [painter]);
  useVideoFrames(player, useCallback(({ currentTime }) => {
    const context = canvas.current?.getContext('2d');
    const at = timeline.toOutput(currentTime) / speed;
    const state = painter?.stateAt(at, at) ?? '|';
    if (!context || drawn.current === state) return;
    drawn.current = state;
    context.clearRect(0, 0, width, height);
    painter?.paint(context, at, at);
  }, [painter, timeline, speed, width, height]));
  return <canvas ref={canvas} width={width} height={height} className="video-mark" style={boxStyle(area, frame)} aria-hidden="true" />;
}
