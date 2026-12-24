import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Box, Size } from '../lib/crop-box';
import type { Span } from '../lib/cuts';
import { drawTransformedFrame, formatTimestamp, type VideoTransform } from '../lib/video-compress';
import { turnedSize } from '../lib/video-crop';
import type { ClipTrim } from '../lib/video-merge-plan';
import { fromTurned, redactSpots, shownAt, toTurned, type VideoRedaction } from '../lib/video-redact';
import { AdjustableBox, CORNERS } from './AdjustableBox';
import { ClipRangeFields } from './ClipRangeFields';
import { DEFAULT_CUSTOM_COLOR, fillOf, RedactFillFields, styleOf, type RedactStyle } from './RedactFillFields';
import { useEdits } from './useEdits';

const PREVIEW_MAX_SIDE = 1280;
/** 換位置時，前後兩段至少要這麼長。 */
const MIN_PART_SEC = 0.05;

const rangeOf = ({ startSec, endSec }: VideoRedaction, totalSec: number): ClipTrim | null =>
  (startSec === 0 && endSec === Infinity ? null : { startSec, endSec: Math.min(endSec, totalSec) });
const describeTime = ({ startSec, endSec }: VideoRedaction) =>
  (startSec === 0 && endSec === Infinity ? '整部影片' : `${formatTimestamp(startSec)} – ${endSec === Infinity ? '最後' : formatTimestamp(endSec)}`);

/** 影片上要遮住的地方。 */
export function useVideoRedactions(player: RefObject<HTMLVideoElement | null>) {
  const edits = useEdits<VideoRedaction>();
  const [style, setStyle] = useState<RedactStyle>('black');
  const [color, setColor] = useState(DEFAULT_CUSTOM_COLOR);
  /** 剛加入或換位置的方框，等畫出來就選到它，可以馬上用方向鍵移動。 */
  const focusNext = useRef(false);
  const { items, current } = edits;

  function select(item: VideoRedaction) {
    edits.select(item.id);
    setStyle(styleOf(item.fill));
    if (item.fill.kind === 'color' && styleOf(item.fill) === 'custom') setColor(item.fill.color);
    // 選到的方框要看得到：不在目前的畫面時，跳到它開始的地方。
    const video = player.current;
    if (video && !shownAt(item, video.currentTime)) video.currentTime = item.startSec;
  }

  return {
    ...edits, style, color, focusNext, select,
    restyle(next: RedactStyle, nextColor: string) {
      setStyle(next);
      setColor(nextColor);
      if (current) edits.replace({ ...current, fill: fillOf(next, nextColor) }, 'fill');
    },
    /** 在畫面中間加一個方框；`source` 是原本畫面的大小。 */
    add(source: Size) {
      const side = Math.min(source.width, source.height) * 0.3;
      const item: VideoRedaction = {
        id: edits.newId(), fill: fillOf(style, color), startSec: 0, endSec: Infinity,
        box: { x: (source.width - side) / 2, y: (source.height - side) / 2, width: side, height: side },
      };
      edits.commit([...items, item]);
      edits.select(item.id);
      focusNext.current = true;
      player.current?.pause();
    },
    /** 從目前畫面起換一個位置：原本的方框到這裡為止，接著用新的方框。做不到時回傳 false。 */
    moveFromHere(): boolean {
      const video = player.current;
      if (!video || !current) return false;
      const at = Number(video.currentTime.toFixed(2));
      if (at < current.startSec + MIN_PART_SEC || at > current.endSec - MIN_PART_SEC) return false;
      const next = { ...current, id: edits.newId(), startSec: at };
      edits.commit(items.flatMap((item) => (item.id === current.id ? [{ ...item, endSec: at }, next] : [item])));
      edits.select(next.id);
      focusNext.current = true;
      video.pause();
      return true;
    },
    summary: items.length ? `遮住 ${items.length} 處` : '沒有遮',
  };
}

type VideoRedactions = ReturnType<typeof useVideoRedactions>;

interface VideoRedactFieldsProps {
  videoRedact: VideoRedactions;
  player: RefObject<HTMLVideoElement | null>;
  /** 原本畫面的大小。 */
  source: Size;
  durationSec: number;
  kept: readonly Span[] | null;
  disabled: boolean;
}

export function VideoRedactFields({ videoRedact, player, source, durationSec, kept, disabled }: VideoRedactFieldsProps) {
  const { items, current, style, color } = videoRedact;
  const [note, setNote] = useState('');
  /** 選了「只在一段時間」的方框。範圍剛好是整部影片時，也要留著時間欄位才能改。 */
  const [partial, setPartial] = useState<number | null>(null);
  const total = Math.floor(durationSec * 100) / 100;
  const range = current && (rangeOf(current, total) ?? (current.id === partial ? { startSec: 0, endSec: total } : null));

  function setRange(next: ClipTrim | null) {
    if (!current) return;
    setPartial(next && current.id);
    const { startSec, endSec } = next ?? { startSec: 0, endSec: Infinity };
    // 遮到最後時不寫秒數，結尾的幾格才不會因為長度算得不準而露出來。
    videoRedact.replace({ ...current, startSec, endSec: endSec >= total ? Infinity : endSec }, 'time');
  }

  return (
    <div className="video-redact">
      <div className="transform-toolbar">
        <button type="button" className="btn btn--secondary btn--compact" disabled={disabled} onClick={() => {
          setNote('');
          videoRedact.add(source);
        }}>加入方框</button>
        <button type="button" className="btn btn--secondary btn--compact" disabled={disabled || !current} onClick={() => videoRedact.remove(current!.id)}>刪除方框</button>
        <button type="button" className="btn btn--secondary btn--compact" disabled={disabled || !videoRedact.canUndo} onClick={videoRedact.undo}>復原</button>
        <button type="button" className="btn btn--secondary btn--compact" disabled={disabled || !videoRedact.canRedo} onClick={videoRedact.redo}>重做</button>
        <button type="button" className="btn btn--ghost btn--compact" disabled={disabled || !items.length} onClick={videoRedact.clear}>清空</button>
      </div>
      {items.length === 0 ? <p className="field__hint">加入方框後，在預覽上拖到要遮的地方，再拉四個角調整大小。</p> : (
        <div className="transform-toolbar" role="group" aria-label="遮住的地方">
          {items.map((item, index) => (
            <button key={item.id} type="button" aria-pressed={item.id === current?.id} disabled={disabled}
              className={`btn btn--secondary btn--compact ${item.id === current?.id ? 'btn--active' : ''}`}
              onClick={() => {
                setNote('');
                videoRedact.select(item);
              }}>第 {index + 1} 處（{describeTime(item)}）</button>
          ))}
        </div>
      )}
      <div className="field-grid">
        <RedactFillFields id="video-redact-color" label={current ? '選取方框的遮蓋方式' : '遮蓋方式'} style={style} color={color} disabled={disabled}
          onChange={videoRedact.restyle} />
      </div>
      {current && (
        <>
          <ClipRangeFields id="video-redact" range={range ?? null} player={player} durationSec={durationSec} kept={kept} disabled={disabled} onChange={setRange}
            words={{ label: '遮住時間', start: '從第幾秒開始遮', end: '遮到第幾秒', fromHere: '從目前畫面開始遮', toHere: '遮到目前畫面' }}
            initial={(end) => {
              const at = player.current?.currentTime ?? 0;
              return { startSec: at > end - 0.2 ? 0 : Number(at.toFixed(2)), endSec: end };
            }} />
          <div className="video-redact__move">
            <button type="button" className="btn btn--secondary" disabled={disabled} onClick={() => setNote(videoRedact.moveFromHere()
              ? '前面的位置不變，現在移動方框，會從目前畫面起用新的位置。'
              : '請先把影片停在東西移動之後的畫面，而且要在這個方框的遮住時間內。')}>從目前畫面起換位置</button>
            <p className="field__hint" role="status">{note || '方框不會自動跟著移動。遮的東西動了，就停在那個畫面按這個按鈕，再把方框拖到新的位置。'}</p>
          </div>
        </>
      )}
    </div>
  );
}

interface VideoRedactPreviewProps {
  videoRedact: VideoRedactions;
  source: Size;
  transform: VideoTransform;
  player: RefObject<HTMLVideoElement | null>;
  /** 正在調整方框時才顯示框線與控制點。 */
  editing: boolean;
}

/** 蓋在預覽上的色塊與馬賽克，位置和輸出的一樣。 */
export function VideoRedactPreview({ videoRedact, source, transform, player, editing }: VideoRedactPreviewProps) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  /** 目前畫面上有哪些方框。 */
  const [visible, setVisible] = useState('');
  const { items, shown, current, setDraft } = videoRedact;
  const { rotation, flipH, flipV } = transform;
  const direction = useMemo(() => ({ rotation, flipH, flipV, crop: null }), [rotation, flipH, flipV]);
  const frame = turnedSize(source, rotation);
  const shrink = Math.min(1, PREVIEW_MAX_SIDE / Math.max(frame.width, frame.height));
  const width = Math.round(frame.width * shrink);
  const height = Math.round(frame.height * shrink);
  /** 選取的色塊半透明，調整時才看得到蓋住了什麼。 */
  const seeThrough = editing && current?.fill.kind === 'color' ? current.id : null;
  const picture = useMemo(() => Object.assign(document.createElement('canvas'), { width, height }), [width, height]);

  useEffect(() => {
    const video = player.current;
    if (!video) return;
    const context = canvas.current?.getContext('2d');
    const whole = picture.getContext('2d');
    if (context) Object.assign(context.canvas, { width, height });
    const spots = redactSpots(shown, source, direction, { width, height });
    const needsPicture = shown.some(({ fill }) => fill.kind === 'mosaic');
    let timer = 0;
    const draw = () => {
      const at = video.currentTime;
      setVisible(shown.filter((item) => shownAt(item, at)).map(({ id }) => id).join());
      if (!context || !whole) return;
      context.clearRect(0, 0, width, height);
      const now = spots.filter(({ item }) => shownAt(item, at));
      if (!now.length) return;
      if (needsPicture && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) drawTransformedFrame(whole, video, source, direction);
      for (const { draw: hide } of now) hide(whole);
      for (const { item, area: { x, y, width: across, height: down } } of now) {
        context.globalAlpha = item.id === seeThrough && video.paused ? 0.6 : 1;
        context.drawImage(picture, x, y, across, down, x, y, across, down);
      }
    };
    const follow = () => {
      cancelAnimationFrame(timer);
      draw();
      if (!video.paused) timer = requestAnimationFrame(follow);
    };
    follow();
    const events = ['play', 'pause', 'timeupdate', 'seeking', 'seeked', 'loadeddata'];
    for (const name of events) video.addEventListener(name, follow);
    return () => {
      cancelAnimationFrame(timer);
      for (const name of events) video.removeEventListener(name, follow);
    };
  }, [shown, seeThrough, source, direction, picture, width, height, player]);

  useEffect(() => {
    if (!videoRedact.focusNext.current) return;
    const box = root.current?.querySelector<HTMLElement>('.redact-box--on');
    if (!box) return;
    videoRedact.focusNext.current = false;
    box.focus({ preventScroll: true });
  }, [items, visible]);

  const onScreen = new Set(visible.split(','));
  const place = (item: VideoRedaction, box: Box) => ({ ...item, box: fromTurned(box, source, direction) });
  return (
    <div ref={root} className="video-redact-layer">
      <canvas ref={canvas} className="video-mark video-mark--whole" aria-hidden="true" />
      {editing && shown.map((item, index) => onScreen.has(String(item.id)) && (
        <AdjustableBox key={item.id} className={`redact-box ${item.id === current?.id ? 'redact-box--on' : ''}`}
          label={`第 ${index + 1} 處，可用方向鍵移動，按 Delete 刪除`} box={toTurned(item.box, source, direction)} image={frame}
          handles={item.id === current?.id ? CORNERS : []}
          onSelect={() => { if (item.id !== current?.id) videoRedact.select(item); }}
          onChange={(box) => setDraft(place(item, box))}
          onSettle={(box) => {
            setDraft(null);
            const next = place(item, box);
            const before = items.find(({ id }) => id === item.id)?.box;
            if (before && (['x', 'y', 'width', 'height'] as const).some((side) => Math.abs(before[side] - next.box[side]) > 0.01)) videoRedact.replace(next, 'box');
          }}
          onDelete={() => videoRedact.remove(item.id)} />
      ))}
    </div>
  );
}
