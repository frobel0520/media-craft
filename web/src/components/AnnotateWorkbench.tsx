import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import {
  annotationAt, boundsOf, drawAnnotations, handlesOf, MAX_TEXT, moveAnnotation, moveHandle, type Annotation, type TextStyle,
} from '../lib/annotate';
import { formatName } from '../lib/image-encoders';
import { boxBetween } from '../lib/redact';
import type { Point } from '../lib/retouch';
import { RETOUCH_MAX_BYTES } from '../lib/retouch-canvas';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { boxStyle } from './AdjustableBox';
import { ColorField } from './ColorField';
import { FilePicker } from './FilePicker';
import { moveRadio } from './ModeSwitch';
import { useEdits } from './useEdits';
import { pointAt, usePhoto } from './usePhoto';

type Kind = Annotation['kind'];
type Tool = Kind | 'select';
type Look = { color: string; percent: number };
/** 一次拖曳。`from` 是開始時的標註；移動量一律從起點算，途中的誤差不會累積。 */
type Drag = { pointer: number; clientX: number; clientY: number; start: Point; latest?: Annotation } & (
  | { action: 'draw'; from: Annotation }
  | { action: 'move'; from: Annotation }
  | { action: 'handle'; from: Annotation; index: number }
  | { action: 'pan'; left: number; top: number }
  | { action: 'place' }
);

const NAMES: Record<Kind, string> = { text: '文字', arrow: '箭頭', box: '方框', marker: '螢光筆', pen: '畫筆' };
const TOOLS: ReadonlyArray<{ id: Tool; label: string; hint: string }> = [
  { id: 'text', label: '文字', hint: '點一下圖片選位置，再輸入文字。文字可以拖曳移動，拖曳角落改大小。' },
  { id: 'arrow', label: '箭頭', hint: '在圖片上從起點拖曳到要指的地方。' },
  { id: 'box', label: '方框', hint: '在圖片上拖曳，框出重點。' },
  { id: 'marker', label: '螢光筆', hint: '在圖片上塗過要強調的字。' },
  { id: 'pen', label: '畫筆', hint: '在圖片上直接畫。' },
  { id: 'select', label: '選取', hint: '點一下標註就能移動、調整或刪除；拖曳空白處可以移動放大後的畫面。' },
];
const COLORS = [
  { value: '#e5262b', label: '紅色' }, { value: '#ffd60a', label: '黃色' }, { value: '#1e9e4a', label: '綠色' },
  { value: '#1a73e8', label: '藍色' }, { value: '#000000', label: '黑色' }, { value: '#ffffff', label: '白色' },
];
const TEXT_STYLES: ReadonlyArray<{ id: TextStyle; label: string }> = [
  { id: 'outline', label: '描邊（迷因字）' }, { id: 'label', label: '底色' }, { id: 'plain', label: '只有文字' },
];
/** 大小以圖片短邊的百分比調整，大圖小圖看起來才一樣。 */
const SIZES = {
  line: { label: '線條粗細', min: 0.2, max: 5, step: 0.2 },
  marker: { label: '筆刷粗細', min: 1, max: 15, step: 0.5 },
  text: { label: '文字大小', min: 2, max: 30, step: 0.5 },
};
type Group = keyof typeof SIZES;
const groupOf = (kind: Kind): Group => (kind === 'text' || kind === 'marker' ? kind : 'line');
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** 在畫面上拖曳不到這個距離，視為點一下。 */
const MIN_DRAG = 5;

/** 在圖片上加文字、箭頭、方框與手繪。每一個標註都能再調整，下載時才真正畫進圖片。 */
export default function AnnotateWorkbench() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const textInput = useRef<HTMLTextAreaElement>(null);
  const drag = useRef<Drag | null>(null);
  /** 下一次更新畫面後，把鍵盤焦點移到選取的標註，按 Delete 才刪得到。 */
  const focusNext = useRef<FocusOptions | null>(null);
  const { items, shown, draft, setDraft, current, commit, ...edits } = useEdits<Annotation>();
  const { photo, busy, error, load, save } = usePhoto(canvas, () => {
    edits.reset();
    setZoom('100');
    setTextAt(null);
  });
  const [tool, setTool] = useState<Tool>('text');
  const [looks, setLooks] = useState<Record<Group, Look>>({
    line: { color: '#e5262b', percent: 0.8 }, marker: { color: '#ffd60a', percent: 4 }, text: { color: '#ffffff', percent: 8 },
  });
  const [textStyle, setTextStyle] = useState<TextStyle>('outline');
  /** 下一段文字要放的位置；沒有點過圖片時放在中間。 */
  const [textAt, setTextAt] = useState<Point | null>(null);
  const [zoom, setZoom] = useState('100');

  const short = photo ? Math.min(photo.width, photo.height) : 1;
  const locked = busy !== null || draft !== null;
  /** 設定欄位要調整的種類：有選取時是選到的那一個，否則是下一個要加的。 */
  const kind = current?.kind ?? (tool === 'select' ? null : tool);
  const group = kind && groupOf(kind);
  const look = group && (current ? { color: current.color, percent: Math.round((1000 * current.size) / short) / 10 } : looks[group]);
  const chosenStyle = current?.kind === 'text' ? current.style : textStyle;

  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!photo || !ctx) return;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.drawImage(photo.preview, 0, 0);
    drawAnnotations(ctx, shown, photo, photo.preview.width / photo.width);
  }, [photo, items, draft]);

  useEffect(() => {
    const options = focusNext.current;
    if (!options || draft) return;
    focusNext.current = null;
    viewport.current?.querySelector<HTMLElement>('.annotate-item--on')?.focus(options);
  });

  const styleOf = (next: Kind) => {
    const { color, percent } = looks[groupOf(next)];
    return { id: edits.newId(), color, size: (percent * short) / 100 };
  };

  function restyle(patch: Partial<Look>) {
    if (!group) return;
    setLooks({ ...looks, [group]: { ...look!, ...patch } });
    if (!current) return;
    const { color = current.color, percent } = patch;
    edits.replace({ ...current, color, size: percent === undefined ? current.size : (percent * short) / 100 }, percent === undefined ? 'color' : 'size');
  }

  function write(text: string) {
    if (current?.kind !== 'text') {
      if (!text.trim() || !photo) return;
      const item: Annotation = { ...styleOf('text'), kind: 'text', text, style: textStyle, at: textAt ?? { x: photo.width / 2, y: photo.height / 2 } };
      edits.select(item.id);
      commit([...items, item], `text${item.id}`);
    } else if (text.trim()) edits.replace({ ...current, text }, 'text');
    else {
      setTextAt(current.at);
      edits.remove(current.id);
    }
  }

  /** 用鍵盤也能加箭頭與方框，再用方向鍵調整。 */
  function add() {
    if (!photo) return;
    const { width, height } = photo;
    const reach = short * 0.15;
    const [x, y] = [width / 2, height / 2];
    const item: Annotation = tool === 'arrow'
      ? { ...styleOf('arrow'), kind: 'arrow', from: { x: x - reach, y: y + reach }, to: { x: x + reach, y: y - reach } }
      : { ...styleOf('box'), kind: 'box', box: { x: x - reach, y: y - reach, width: reach * 2, height: reach * 2 } };
    commit([...items, item]);
    edits.select(item.id);
    focusNext.current = {};
  }

  /** 剛用指標操作完，已經看得到它，不需要捲動畫面。 */
  function pick(id: number | null) {
    edits.select(id);
    focusNext.current = id === null ? null : { preventScroll: true };
  }

  function start(event: PointerEvent<HTMLElement>, next: Pick<Drag, 'action'> & Partial<Drag>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointer: event.pointerId, clientX: event.clientX, clientY: event.clientY, start: pointAt(event, canvas.current!, photo!), ...next,
    } as Drag;
  }

  /** 觸控不準，按到附近也算。 */
  function itemAt(event: PointerEvent<HTMLElement>) {
    const tolerance = (event.pointerType === 'touch' ? 20 : 8) * (photo!.width / canvas.current!.getBoundingClientRect().width);
    return annotationAt(items, pointAt(event, canvas.current!, photo!), tolerance, photo!);
  }

  /** 按住可以直接移動的標註。畫箭頭與方框時只有選取中的能移動，才能從別的標註上開始畫。 */
  function movable(event: PointerEvent<HTMLElement>) {
    if (tool === 'marker' || tool === 'pen') return undefined;
    const hit = itemAt(event);
    return tool === 'select' || hit?.id === current?.id || (tool === 'text' && hit?.kind === 'text') ? hit : undefined;
  }

  function begin(event: PointerEvent<HTMLCanvasElement>) {
    if (!photo || locked || drag.current || event.button !== 0) return;
    const hit = movable(event);
    if (hit) {
      start(event, { action: 'move', from: hit });
      edits.select(hit.id);
      return;
    }
    if (tool === 'select') {
      start(event, { action: 'pan', left: viewport.current!.scrollLeft, top: viewport.current!.scrollTop });
      edits.select(null);
    } else if (tool === 'text') start(event, { action: 'place' });
    else {
      const at = pointAt(event, event.currentTarget, photo);
      const base = styleOf(tool);
      const from: Annotation = tool === 'arrow' ? { ...base, kind: tool, from: at, to: at }
        : tool === 'box' ? { ...base, kind: tool, box: { ...at, width: 0, height: 0 } }
          : { ...base, kind: tool, points: [at] };
      start(event, { action: 'draw', from, latest: from });
      edits.select(null);
      if ('points' in from) setDraft(from);
    }
  }

  function follow(event: PointerEvent<HTMLElement>) {
    if (!photo) return;
    const active = drag.current;
    if (!active) {
      if (event.currentTarget === canvas.current) {
        canvas.current.style.cursor = movable(event) ? 'move' : tool === 'select' ? 'grab' : tool === 'text' ? 'text' : '';
      }
      return;
    }
    if (active.pointer !== event.pointerId) return;
    const at = pointAt(event, canvas.current!, photo);
    if (active.action === 'pan') {
      viewport.current!.scrollLeft = active.left + active.clientX - event.clientX;
      viewport.current!.scrollTop = active.top + active.clientY - event.clientY;
      return;
    }
    if (active.action === 'place') return;
    if (active.action === 'move') active.latest = moveAnnotation(active.from, at.x - active.start.x, at.y - active.start.y, photo);
    else if (active.action === 'handle') {
      const grip = handlesOf(active.from, photo)[active.index].at;
      active.latest = moveHandle(active.from, active.index, {
        x: Math.min(photo.width, Math.max(0, grip.x + at.x - active.start.x)), y: Math.min(photo.height, Math.max(0, grip.y + at.y - active.start.y)),
      }, photo);
    } else {
      const item = active.latest!;
      active.latest = item.kind === 'arrow' ? { ...item, to: at }
        : item.kind === 'box' ? { ...item, box: boxBetween(active.start, at) }
          : 'points' in item ? { ...item, points: [...item.points, at] } : item;
    }
    setDraft(active.latest!);
  }

  function finish(event: PointerEvent<HTMLElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    drag.current = null;
    setDraft(null);
    if (active.action === 'pan') return;
    if (active.action === 'place') {
      const hit = itemAt(event);
      pick(hit?.id ?? null);
      if (hit) return;
      setTextAt(pointAt(event, canvas.current!, photo!));
      textInput.current?.focus();
      return;
    }
    const still = Math.hypot(event.clientX - active.clientX, event.clientY - active.clientY) < MIN_DRAG;
    const latest = active.latest ?? active.from;
    if (active.action !== 'draw') {
      if (!still) edits.replace(latest, 'drag');
      pick(latest.id);
      return;
    }
    // 沒有拉開就放開：選取按到的標註，不留下看不見的小箭頭或小框。
    if (still && !('points' in latest)) {
      pick(itemAt(event)?.id ?? null);
      return;
    }
    commit([...items, latest]);
    if (!('points' in latest)) pick(latest.id);
  }

  const dragging = { onPointerMove: follow, onPointerUp: finish, onPointerCancel: finish };

  /** 方向鍵移動整個標註或一個控制點；按住 Shift 移動得比較快。 */
  function press(event: KeyboardEvent, item: Annotation, index?: number) {
    if (!photo) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      edits.remove(item.id);
      return;
    }
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    const step = Math.max(1, Math.round(Math.max(photo.width, photo.height) * (event.shiftKey ? 0.1 : 0.01)));
    const [dx, dy] = [arrow[0] * step, arrow[1] * step];
    if (index === undefined) {
      edits.replace(moveAnnotation(item, dx, dy, photo), 'move');
      return;
    }
    const { x, y } = handlesOf(item, photo)[index].at;
    edits.replace(moveHandle(item, index, { x: Math.min(photo.width, Math.max(0, x + dx)), y: Math.min(photo.height, Math.max(0, y + dy)) }, photo), `handle${index}-`);
  }

  function snapText(top: boolean) {
    if (current?.kind !== 'text' || !photo) return;
    const { height } = boundsOf(current, photo);
    const gap = photo.height * 0.03 + height / 2;
    edits.replace({ ...current, at: { x: photo.width / 2, y: top ? gap : photo.height - gap } }, 'snap');
  }

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">圖片加文字與標註</h1>
        <p className="hero__desc">在截圖或照片上加文字、箭頭、方框與螢光筆，也能做迷因圖。加上去的都能再移動與修改，輸出時清除拍攝地點等隱私資訊。檔案不會離開你的裝置。</p>
      </section>
      <FilePicker what="圖片" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" formats="JPEG、PNG、WebP"
        limits="最大 20 MB、2,400 萬像素，照原尺寸輸出" maxBytes={RETOUCH_MAX_BYTES}
        disabled={locked} current={photo?.name} onFiles={([file]) => void load(file)} />
      <section className="panel retouch-panel" aria-label="圖片加文字與標註" hidden={!photo}>
        {photo && (
          <>
            <div className="transform-toolbar" role="radiogroup" aria-label="要加的標註" onKeyDown={moveRadio}>
              {TOOLS.map(({ id, label }) => (
                <button key={id} type="button" role="radio" aria-checked={tool === id} tabIndex={tool === id ? 0 : -1} disabled={locked}
                  className={`btn btn--compact ${tool === id ? 'btn--secondary btn--active' : 'btn--ghost'}`}
                  onClick={() => {
                    setTool(id);
                    edits.select(null);
                  }}>{label}</button>
              ))}
            </div>
            <p className="field__hint">{TOOLS.find(({ id }) => id === tool)!.hint}</p>
            <div className="retouch-actions">
              <button type="button" className="btn btn--secondary" disabled={locked || !current} onClick={() => edits.remove(current!.id)}>刪除</button>
              <button type="button" className="btn btn--secondary" disabled={locked || !edits.canUndo} onClick={edits.undo}>復原</button>
              <button type="button" className="btn btn--secondary" disabled={locked || !edits.canRedo} onClick={edits.redo}>重做</button>
              <button type="button" className="btn btn--ghost" disabled={locked || !items.length} onClick={edits.clear}>清空</button>
            </div>
          </>
        )}
        {/* 設定放在圖片旁邊或下面，選取不同的標註時圖片才不會跳動。 */}
        <div className="annotate-columns">
          <div ref={viewport} className="retouch-viewport redact-viewport">
            <div className="retouch-stage" data-zoom={zoom} style={photo ? { '--photo-ratio': photo.width / photo.height } as CSSProperties : undefined}>
              <canvas ref={canvas} className="retouch-image" aria-label="標註畫布" onPointerDown={begin} {...dragging} />
              {photo && shown.map((item, index) => (
                <div key={item.id} className="annotate-layer">
                  <div className={`annotate-item ${item === current ? 'annotate-item--on' : ''}`} data-kind={item.kind} role="group" tabIndex={0}
                    aria-label={`第 ${index + 1} 個標註：${item.kind === 'text' ? item.text : NAMES[item.kind]}，可用方向鍵移動，按 Delete 刪除`}
                    style={boxStyle(boundsOf(item, photo), photo)} onFocus={() => edits.select(item.id)} onKeyDown={(event) => press(event, item)} />
                  {item === current && handlesOf(item, photo).map(({ label, at, dx = 0, dy = 0 }, handle) => (
                    <button key={label} type="button" className="crop-handle annotate-handle" aria-label={`${label}，可用方向鍵移動`} data-x={dx} data-y={dy}
                      style={{ left: `${(100 * at.x) / photo.width}%`, top: `${(100 * at.y) / photo.height}%`, cursor: !dx ? 'move' : dx === dy ? 'nwse-resize' : 'nesw-resize' }}
                      onPointerDown={(event) => {
                        if (event.button === 0 && !drag.current && !busy) start(event, { action: 'handle', from: item, index: handle });
                      }} {...dragging} onKeyDown={(event) => press(event, item, handle)} />
                  ))}
                </div>
              ))}
              {photo && tool === 'text' && !current && textAt && (
                <span className="annotate-caret" aria-hidden="true" style={{ left: `${(100 * textAt.x) / photo.width}%`, top: `${(100 * textAt.y) / photo.height}%` }} />
              )}
            </div>
          </div>
          {photo && (
            <div className="annotate-settings">
              {current && <p className="field__hint">正在調整選取的{NAMES[current.kind]}</p>}
              <div className="field-grid">
                {kind === 'text' && (
                  <label className="field annotate-text">
                    <span className="field__label">文字</span>
                    <textarea ref={textInput} className="field__input" rows={2} maxLength={MAX_TEXT} disabled={locked}
                      placeholder="輸入要加的文字，按 Enter 換行" value={current?.kind === 'text' ? current.text : ''}
                      onChange={(event) => write(event.currentTarget.value)} />
                  </label>
                )}
                {kind === 'text' && (
                  <label className="field">
                    <span className="field__label">文字樣式</span>
                    <select className="field__input" value={chosenStyle} disabled={locked} onChange={(event) => {
                      const style = event.currentTarget.value as TextStyle;
                      setTextStyle(style);
                      if (current?.kind === 'text') edits.replace({ ...current, style }, 'style');
                    }}>
                      {TEXT_STYLES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                    </select>
                  </label>
                )}
                {group && look && (
                  <>
                    <div className="field">
                      <span className="field__label">顏色</span>
                      <div className="annotate-colors" role="radiogroup" aria-label="顏色" onKeyDown={moveRadio}>
                        {COLORS.map(({ value, label }, index) => {
                          const on = look.color === value;
                          return (
                            <button key={value} type="button" role="radio" aria-checked={on} aria-label={label} title={label} disabled={locked}
                              tabIndex={on || (index === 0 && !COLORS.some((color) => color.value === look.color)) ? 0 : -1}
                              className="annotate-color" style={{ '--swatch': value } as CSSProperties} onClick={() => restyle({ color: value })} />
                          );
                        })}
                      </div>
                    </div>
                    <ColorField id="annotate-color" label="自訂顏色" value={look.color} disabled={locked} onChange={(color) => restyle({ color })} />
                    <label className="field">
                      <span className="field__label">{SIZES[group].label}：短邊的 {look.percent}%</span>
                      <input type="range" min={SIZES[group].min} max={SIZES[group].max} step={SIZES[group].step} value={look.percent} disabled={locked}
                        onChange={(event) => restyle({ percent: event.currentTarget.valueAsNumber })} />
                    </label>
                  </>
                )}
                {(tool === 'arrow' || tool === 'box') && <button type="button" className="btn btn--secondary" disabled={locked} onClick={add}>加入{NAMES[tool]}</button>}
                {kind === 'text' && (
                  <div className="retouch-actions">
                    <button type="button" className="btn btn--secondary" disabled={locked || !current} onClick={() => snapText(true)}>移到上方</button>
                    <button type="button" className="btn btn--secondary" disabled={locked || !current} onClick={() => snapText(false)}>移到下方</button>
                  </div>
                )}
                <label className="field">
                  <span className="field__label">顯示比例</span>
                  <select className="field__input" value={zoom} disabled={locked} onChange={(event) => setZoom(event.currentTarget.value)}>
                    <option value="100">完整顯示</option>
                    <option value="150">150%</option>
                    <option value="200">200%</option>
                  </select>
                </label>
              </div>
            </div>
          )}
        </div>
      </section>
      {photo || busy ? (
        <ActionBar error={error} status={busy === 'load' ? '正在開啟圖片…' : busy ? '正在產生圖片…'
          : items.length ? `已加 ${items.length} 個標註，輸出 ${photo!.width} × ${photo!.height} px` : '還沒有加任何標註'}>
          {photo && items.length > 0 && <ContinueButton disabled={locked}
            onUse={(deliver) => void save('annotated', (ctx) => drawAnnotations(ctx, items, photo!, 1), deliver)} />}
          <button type="button" className="btn btn--primary" disabled={locked || !photo || !items.length}
            onClick={() => void save('annotated', (ctx) => drawAnnotations(ctx, items, photo!, 1))}>下載 {photo ? formatName(photo.type) : '圖片'}</button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
