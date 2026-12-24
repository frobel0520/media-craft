import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Box, Size } from '../lib/crop-box';
import type { Span } from '../lib/cuts';
import { formatTimestamp } from '../lib/video-compress';
import { markVisibleAt, type VideoMark } from '../lib/video-mark';
import { MIN_CLIP_SEC, setTrimEdge, type ClipTrim } from '../lib/video-merge-plan';
import { drawWatermark, normalizeWatermarkText } from '../lib/watermark';
import { boxStyle } from './AdjustableBox';
import { moveRadio } from './ModeSwitch';
import { NumberField } from './NumberField';
import { useWatermark, WatermarkFields, type WatermarkSettings } from './WatermarkFields';

const DEFAULTS: WatermarkSettings = {
  kind: 'text', text: '', color: '#ffffff', textScale: 6, logoScale: 20, opacity: 100, position: 'bottom-right',
};
const CONTENTS = [{ id: null, label: '不加' }, { id: 'text', label: '文字' }, { id: 'image', label: '圖片或商標' }] as const;
/** 選「只在一段時間」時先給片頭這麼長，標題通常夠看。 */
const TITLE_SEC = 5;
const PREVIEW_MAX_SIDE = 1920;

/** 影片上的文字或商標，以及它出現的時間。 */
export function useVideoMark(player: RefObject<HTMLVideoElement | null>) {
  const [on, setOn] = useState(false);
  const [range, setRange] = useState<ClipTrim | null>(null);
  /** 正在調整的東西要看得到：畫面停在沒有文字的地方時，跳到有的地方。 */
  const watermark = useWatermark(DEFAULTS, true, () => {
    const video = player.current;
    if (video && range && (video.currentTime < range.startSec || video.currentTime >= range.endSec)) video.currentTime = range.startSec;
  });
  const { settings, logo } = watermark;
  const options = on ? watermark.options : null;
  const mark = useMemo<VideoMark | null>(
    () => options && { options, startSec: range?.startSec ?? 0, endSec: range?.endSec ?? Infinity }, [options, range],
  );
  const what = settings.kind === 'text' ? `「${normalizeWatermarkText(settings.text)}」` : logo?.name;
  return {
    on, setOn, range, setRange, watermark, mark,
    ready: !on || watermark.ready,
    /** 選了要加、但還沒有內容時的說明。 */
    missing: on ? watermark.options ? '' : settings.kind === 'text' ? '請輸入要加的文字，或選「不加」' : '請選取圖片或商標，或選「不加」' : '',
    summary: !mark ? '沒有加' : `${what}，${range ? `${formatTimestamp(range.startSec)} – ${formatTimestamp(range.endSec)}` : '整部影片'}`,
    /** 會影響結果的設定。 */
    key: mark && [settings, logo?.id, range],
  };
}

interface VideoMarkFieldsProps {
  videoMark: ReturnType<typeof useVideoMark>;
  player: RefObject<HTMLVideoElement | null>;
  durationSec: number;
  /** 影片保留的各段。 */
  kept: readonly Span[] | null;
  disabled: boolean;
}

export function VideoMarkFields({ videoMark, player, durationSec, kept, disabled }: VideoMarkFieldsProps) {
  const { on, setOn, range, setRange, watermark } = videoMark;
  const total = Math.floor(durationSec * 100) / 100;
  const span = Math.min(MIN_CLIP_SEC, total);
  const chosen = on ? watermark.settings.kind : null;

  function select(next: ClipTrim) {
    setRange(next);
    // 結束的那一刻已經沒有文字，所以停在前一點點。
    if (player.current) player.current.currentTime = next.startSec !== range?.startSec ? next.startSec : Math.max(next.startSec, next.endSec - 0.05);
  }
  const setToCurrent = (edge: 'start' | 'end') => range && player.current && setRange(setTrimEdge(range, edge, player.current.currentTime, total));

  return (
    <>
      <div className="transform-toolbar" role="radiogroup" aria-label="要加的內容" onKeyDown={moveRadio}>
        {CONTENTS.map(({ id, label }) => (
          <button key={label} type="button" role="radio" aria-checked={chosen === id} tabIndex={chosen === id ? 0 : -1} disabled={disabled}
            className={`btn btn--secondary btn--compact ${chosen === id ? 'btn--active' : ''}`}
            onClick={() => {
              setOn(id !== null);
              if (id) watermark.change({ kind: id });
            }}>
            {label}
          </button>
        ))}
      </div>
      {on && (
        <>
          <WatermarkFields watermark={watermark} id="video-mark" placeholder="例如：標題、來源或 © 你的名字" textLabel="文字" showKinds={false} disabled={disabled} />
          <div className="video-mark-time">
            <label className="field">
              <span className="field__label">出現時間</span>
              <select className="field__input" value={range ? 'part' : 'whole'} disabled={disabled} onChange={(event) => {
                if (event.currentTarget.value === 'whole') return setRange(null);
                const startSec = Number((kept?.[0]?.startSec ?? 0).toFixed(2));
                select({ startSec, endSec: Number(Math.min(kept?.[0]?.endSec ?? total, startSec + TITLE_SEC, total).toFixed(2)) });
              }}>
                <option value="whole">整部影片</option>
                <option value="part">只在一段時間</option>
              </select>
            </label>
            {range && (
              <div className="trim-fields">
                <NumberField id="video-mark-start" label="出現秒數" decimals={2} value={range.startSec} min={0} max={Number((range.endSec - span).toFixed(2))}
                  onChange={(startSec) => select({ ...range, startSec })} />
                <NumberField id="video-mark-end" label="消失秒數" decimals={2} value={range.endSec} min={Number((range.startSec + span).toFixed(2))} max={total}
                  onChange={(endSec) => select({ ...range, endSec })} />
                <button type="button" className="btn btn--secondary" disabled={disabled} onClick={() => setToCurrent('start')}>從目前畫面出現</button>
                <button type="button" className="btn btn--secondary" disabled={disabled} onClick={() => setToCurrent('end')}>到目前畫面消失</button>
              </div>
            )}
          </div>
          {range && kept && !kept.some(({ startSec, endSec }) => range.startSec < endSec && range.endSec > startSec) && (
            <p className="alert alert--note" role="status">這段時間不在「時間裁切」保留的片段裡，輸出的影片不會出現。</p>
          )}
        </>
      )}
    </>
  );
}

interface VideoMarkPreviewProps {
  mark: VideoMark;
  /** 留下的範圍；文字放在這裡面。 */
  area: Box;
  /** 轉好方向之後的整個畫面。 */
  frame: Size;
  player: RefObject<HTMLVideoElement | null>;
}

/** 蓋在預覽上的文字或商標，位置和輸出的一樣。 */
export function VideoMarkPreview({ mark, area, frame, player }: VideoMarkPreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(true);
  const shrink = Math.min(1, PREVIEW_MAX_SIDE / Math.max(area.width, area.height));
  const width = Math.round(area.width * shrink);
  const height = Math.round(area.height * shrink);

  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    Object.assign(context.canvas, { width, height });
    drawWatermark(context, width, height, mark.options);
  }, [mark.options, width, height]);

  useEffect(() => {
    const video = player.current;
    if (!video) return;
    const check = () => setVisible(markVisibleAt(mark, video.currentTime));
    check();
    const events = ['timeupdate', 'seeking', 'seeked'];
    for (const name of events) video.addEventListener(name, check);
    return () => {
      for (const name of events) video.removeEventListener(name, check);
    };
  }, [mark, player]);

  return <canvas ref={canvas} className="video-mark" hidden={!visible} style={boxStyle(area, frame)} aria-hidden="true" />;
}
