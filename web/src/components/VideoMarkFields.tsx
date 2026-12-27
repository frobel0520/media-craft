import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Box, Size } from '../lib/crop-box';
import type { Span } from '../lib/cuts';
import type { Playhead } from '../lib/playhead';
import { markBox, markVisibleAt, MAX_MARKS, offsetAt, type VideoMark } from '../lib/video-mark';
import type { ClipTrim } from '../lib/video-merge-plan';
import { drawWatermark, normalizeWatermarkText, type WatermarkPosition } from '../lib/watermark';
import { AdjustableBox, boxStyle } from './AdjustableBox';
import { ClipRangeFields, VIDEO_TIMELINE, type Timeline } from './ClipRangeFields';
import { readLogo, sortLogo, type Logo } from './LogoField';
import { moveRadio } from './ModeSwitch';
import { useEdits } from './useEdits';
import { useVideoFrames } from './useVideoFrames';
import { WatermarkFields, watermarkOptions, type WatermarkSettings } from './WatermarkFields';

const DEFAULTS: WatermarkSettings = {
  kind: 'text', text: '', color: '#ffffff', textScale: 6, logoScale: 20, opacity: 100, position: 'bottom-right',
};
type Kind = WatermarkSettings['kind'];
const CONTENTS = [{ id: 'text', label: '文字' }, { id: 'image', label: '圖片或商標' }] as const;
/** 同時出現的不要疊在一起：先找還沒有字的那一排，都有了再找空的位置。 */
const PLACES: readonly WatermarkPosition[] = ['bottom', 'top', 'center', 'top-left', 'top-right', 'bottom-left', 'bottom-right', 'left', 'right'];
const rowOf = (position: WatermarkPosition) => position.replace(/-?(left|right)$/, '') || 'center';
/** 選「只在一段時間」時先給片頭這麼長，標題通常夠看。 */
const TITLE_SEC = 5;
const PREVIEW_MAX_SIDE = 1920;
/** 按鈕上只放得下幾個字。 */
const NAME_LENGTH = 8;

interface MarkItem {
  id: number;
  settings: WatermarkSettings;
  logo: Logo | null;
  /** 整部都出現時是 null。 */
  range: ClipTrim | null;
}

const toMark = ({ settings, logo, range }: MarkItem): VideoMark | null => {
  const options = watermarkOptions(settings, logo, true);
  return options && { options, startSec: range?.startSec ?? 0, endSec: range?.endSec ?? Infinity };
};
const describeTime = (range: ClipTrim | null, { whole, format }: Timeline) => (range ? `${format(range.startSec)} – ${format(range.endSec)}` : whole);
function nameOf({ settings, logo }: MarkItem): string {
  if (settings.kind === 'image') return logo?.name ?? '還沒選圖片';
  const text = normalizeWatermarkText(settings.text);
  return text ? `「${text}」` : '還沒輸入文字';
}
const shorten = (name: string) => (name.length > NAME_LENGTH + 3 ? `${name.slice(0, NAME_LENGTH)}…${name.startsWith('「') ? '」' : ''}` : name);

/** 影片或 GIF 上的文字與商標，各有自己的位置與出現的時間。 */
export function useVideoMark(player: RefObject<Playhead | null>, timeline = VIDEO_TIMELINE, defaults: Partial<WatermarkSettings> = {}) {
  const edits = useEdits<MarkItem>();
  const { items, shown } = edits;
  /** 沒有特別選哪一個時（例如剛復原），就是最後放的那個。 */
  const current = edits.current ?? shown.at(-1);
  /** 正在讀取圖片的是哪一個。 */
  const [loading, setLoading] = useState<number | null>(null);
  const [error, setError] = useState('');
  /** 復原時可能要再用到，所以整個工具關掉時才釋放。 */
  const bitmaps = useRef<ImageBitmap[]>([]);
  useEffect(() => () => { for (const bitmap of bitmaps.current.splice(0)) bitmap.close(); }, []);
  /** 讀完圖片時，設定可能已經改過了。 */
  const latest = useRef(edits);
  latest.current = edits;

  const marks = useMemo(() => items.map(toMark).filter((mark) => mark !== null), [items]);
  const empty = items.findIndex((item) => !toMark(item));

  /** 正在調整的要看得到：畫面停在它沒出現的時候，就跳到它出現的時候。 */
  function show({ range }: MarkItem) {
    const video = player.current;
    if (video && range && (video.currentTime < range.startSec || video.currentTime >= range.endSec)) video.currentTime = range.startSec;
  }
  function add(kind: Kind, totalSec: number) {
    const before = current;
    const taken = items.filter(({ range }) => !range).map(({ settings }) => settings.position);
    const free = PLACES.find((place) => !taken.some((other) => rowOf(other) === rowOf(place))) ?? PLACES.find((place) => !taken.includes(place)) ?? 'center';
    const last = before?.range;
    // 前一個只出現一段時間時，新的接在它後面；整部都在的，就換一個空的位置。
    const range = last && last.endSec + timeline.shortestSec <= totalSec
      ? { startSec: last.endSec, endSec: Number(Math.min(totalSec, last.endSec * 2 - last.startSec).toFixed(2)) } : null;
    const position = before && !range ? free : before?.settings.position;
    const item: MarkItem = {
      id: edits.newId(), logo: null, range,
      settings: { ...DEFAULTS, ...defaults, ...before?.settings, kind, text: '', offset: range ? before?.settings.offset : undefined, ...(position && { position }) },
    };
    edits.commit([...items, item]);
    edits.select(item.id);
    setError('');
    show(item);
  }

  return {
    ...edits, current, timeline, marks, add, on: items.length > 0,
    ready: empty < 0 && loading === null,
    /** 選了要加、但還沒有內容時的說明。 */
    missing: empty < 0 ? '' : items.length === 1
      ? items[0]!.settings.kind === 'text' ? '請輸入要加的文字，或選「不加」' : '請選取圖片或商標，或選「不加」'
      : `第 ${empty + 1} 個${items[empty]!.settings.kind === 'text' ? '還沒輸入文字' : '還沒選圖片'}，請補上或刪除`,
    summary: !items.length ? '沒有加' : items.length > 1 ? `放了 ${items.length} 個` : marks.length ? `${nameOf(items[0]!)}，${describeTime(items[0]!.range, timeline)}` : '沒有加',
    /** 會影響結果的設定。 */
    key: items.map(({ settings, logo, range }) => [settings, logo?.id, range]),
    pick(item: MarkItem) {
      edits.select(item.id);
      setError('');
      show(item);
    },
    setRange: (range: ClipTrim | null) => { if (current) edits.replace({ ...current, range }, 'time'); },
    /** 換影片後時間對不上，全部改回整部。 */
    forgetTimes: () => edits.load(items.map((item) => ({ ...item, range: null }))),
    change(patch: Partial<WatermarkSettings>) {
      if (!current) return;
      const next = { ...current, settings: { ...current.settings, ...patch } };
      edits.replace(next, Object.keys(patch).join());
      show(next);
    },
    picked: {
      logo: current?.logo ?? null, loading: loading !== null, error,
      async choose(files: File[]) {
        const { file, notice } = sortLogo(files);
        setError(notice);
        if (!file || !current) return;
        const { id } = current;
        setLoading(id);
        try {
          const logo = await readLogo(file);
          bitmaps.current.push(logo.bitmap);
          const target = latest.current.items.find((item) => item.id === id);
          if (target) latest.current.replace({ ...target, logo }, `logo${logo.id}`);
        } catch (failure) {
          setError((failure as Error).message);
        } finally {
          setLoading(null);
        }
      },
      remove() {
        if (current) edits.replace({ ...current, logo: null }, 'logo');
      },
    },
    /** 預覽用；拖曳中的也算。 */
    shownMarks: useMemo(() => shown.flatMap((item) => {
      const mark = toMark(item);
      return mark ? [{ item, mark }] : [];
    }), [shown]),
  };
}

type VideoMarks = ReturnType<typeof useVideoMark>;

interface VideoMarkFieldsProps {
  videoMark: VideoMarks;
  player: RefObject<Playhead | null>;
  durationSec: number;
  /** 影片保留的各段。 */
  kept: readonly Span[] | null;
  disabled: boolean;
}

export function VideoMarkFields({ videoMark, player, durationSec, kept, disabled }: VideoMarkFieldsProps) {
  const { timeline, items, current, add, change, picked, setRange } = videoMark;
  const total = Math.floor(durationSec * 100) / 100;
  // 只有一個時可以改成「不加」；有好幾個時改用刪除。
  const contents = items.length > 1 ? CONTENTS : [{ id: null, label: '不加' }, ...CONTENTS] as const;
  const chosen = current?.settings.kind ?? null;

  return (
    <div className="video-marks">
      {items.length > 1 && (
        <div className="transform-toolbar" role="group" aria-label="放上去的文字與圖片">
          {items.map((item) => (
            <button key={item.id} type="button" aria-pressed={item.id === current?.id} disabled={disabled}
              className={`btn btn--secondary btn--compact ${item.id === current?.id ? 'btn--active' : ''}`} onClick={() => videoMark.pick(item)}>
              {shorten(nameOf(item))}（{describeTime(item.range, timeline)}）
            </button>
          ))}
        </div>
      )}
      <div className="transform-toolbar" role="radiogroup" aria-label="要加的內容" onKeyDown={moveRadio}>
        {contents.map(({ id, label }) => (
          <button key={label} type="button" role="radio" aria-checked={chosen === id} tabIndex={chosen === id ? 0 : -1} disabled={disabled}
            className={`btn btn--secondary btn--compact ${chosen === id ? 'btn--active' : ''}`}
            onClick={() => {
              if (id === null) videoMark.clear();
              else if (current) change({ kind: id });
              else add(id, total);
            }}>
            {label}
          </button>
        ))}
      </div>
      {current && (
        <div>
          <WatermarkFields key={current.id} watermark={{ settings: current.settings, change, picked }} id="video-mark" placeholder="例如：標題、來源或 © 你的名字" textLabel="文字" showKinds={false} disabled={disabled} />
          <ClipRangeFields id="video-mark" timeline={timeline} range={current.range} player={player} durationSec={durationSec} kept={kept} disabled={disabled} onChange={setRange}
            words={{ label: '出現時間', start: '出現秒數', end: '消失秒數', fromHere: '從目前畫面出現', toHere: '到目前畫面消失' }}
            initial={(end) => {
              const startSec = Number((kept?.[0]?.startSec ?? 0).toFixed(2));
              return { startSec, endSec: Number(Math.min(kept?.[0]?.endSec ?? end, startSec + TITLE_SEC, end).toFixed(2)) };
            }} />
        </div>
      )}
      {(items.length > 0 || videoMark.canUndo) && (
        <div className="transform-toolbar">
          {items.length > 0 && <button type="button" className="btn btn--secondary btn--compact" disabled={disabled || items.length >= MAX_MARKS || !!videoMark.missing} onClick={() => add('text', total)}>再放一個</button>}
          {items.length > 1 && <button type="button" className="btn btn--secondary btn--compact" disabled={disabled} onClick={() => videoMark.remove(current!.id)}>刪除這個</button>}
          <button type="button" className="btn btn--secondary btn--compact" disabled={disabled || !videoMark.canUndo} onClick={videoMark.undo}>復原</button>
          <button type="button" className="btn btn--secondary btn--compact" disabled={disabled || !videoMark.canRedo} onClick={videoMark.redo}>重做</button>
        </div>
      )}
      {items.length > 0 && <p className="field__hint">{items.length >= MAX_MARKS ? `最多放 ${MAX_MARKS} 個。` : '直接在預覽上拖曳，可以放到任何位置。'}</p>}
    </div>
  );
}

interface VideoMarkPreviewProps {
  videoMark: VideoMarks;
  /** 留下的範圍；文字放在這裡面。 */
  area: Box;
  /** 轉好方向之後的整個畫面。 */
  frame: Size;
  player: RefObject<Playhead | null>;
  /** 正在調整時才能拖曳。 */
  editing: boolean;
}

/** 蓋在預覽上的文字與商標，位置和輸出的一樣。 */
export function VideoMarkPreview({ videoMark, area, frame, player, editing }: VideoMarkPreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  /** 目前畫面上有哪幾個。 */
  const [visible, setVisible] = useState('');
  const { shownMarks, items, setDraft } = videoMark;
  const selected = videoMark.current?.id;
  const shrink = Math.min(1, PREVIEW_MAX_SIDE / Math.max(area.width, area.height));
  const [width, height] = [Math.round(area.width * shrink), Math.round(area.height * shrink)];
  const measure = useMemo(() => document.createElement('canvas').getContext('2d'), []);
  // 內容或大小改變時要重畫，即使看得到的還是那幾個。
  const drawn = useMemo(() => ({ marks: shownMarks, width, height, ids: '' }), [shownMarks, width, height]);

  useVideoFrames(player, useCallback(({ currentTime, frameEnd }) => {
    const showing = drawn.marks.filter(({ mark }) => markVisibleAt(mark, currentTime, frameEnd));
    const ids = `${showing.map(({ item }) => item.id).join()};`;
    setVisible(ids);
    const context = canvas.current?.getContext('2d');
    if (!context || drawn.ids === ids) return;
    drawn.ids = ids;
    context.clearRect(0, 0, drawn.width, drawn.height);
    for (const { mark } of showing) drawWatermark(context, drawn.width, drawn.height, mark.options);
  }, [drawn]));

  const onScreen = new Set(visible.slice(0, -1).split(','));
  const size = { width: area.width, height: area.height };
  return (
    <div className="video-redact-layer" style={{ inset: 'auto', ...boxStyle(area, frame) }}>
      <canvas ref={canvas} width={width} height={height} className="video-mark video-mark--whole" aria-hidden="true" />
      {editing && measure && shownMarks.map(({ item, mark: { options } }) => {
        if (!onScreen.has(String(item.id)) || options.position === 'tile') return null;
        const move = (box: Box) => ({ ...item, settings: { ...item.settings, offset: offsetAt(measure, size, options, box) } });
        return (
          <AdjustableBox key={item.id} className={`redact-box ${item.id === selected ? 'redact-box--on' : ''}`} label={`${nameOf(item)}，可用方向鍵移動，按 Delete 刪除`}
            box={markBox(measure, size, options)} image={size} handles={[]}
            onSelect={() => { if (item.id !== selected) videoMark.pick(item); }}
            onChange={(box) => setDraft(move(box))}
            onSettle={(box) => {
              setDraft(null);
              const next = move(box);
              const before = items.find(({ id }) => id === item.id)?.settings.offset ?? { x: 0, y: 0 };
              if (Math.abs(before.x - next.settings.offset.x) + Math.abs(before.y - next.settings.offset.y) > 0.0001) videoMark.replace(next, 'place');
            }}
            onDelete={() => videoMark.remove(item.id)} />
        );
      })}
    </div>
  );
}
