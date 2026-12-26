import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { minHeight, minWidth, moveBox, roundBox, type Box } from '../lib/crop-box';
import { PHOTO_ACCEPT, PHOTO_FORMATS } from '../lib/file-accept';
import { formatName } from '../lib/image-encoders';
import { boxBetween, drawRedactions, type Redaction } from '../lib/redact';
import type { Point } from '../lib/retouch';
import { PHOTO_LIMITS, PHOTO_MAX_BYTES } from '../lib/photo-limits';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { AdjustableBox, CORNERS } from './AdjustableBox';
import { FilePicker } from './FilePicker';
import { Hero } from './Hero';
import { ModeSwitch } from './ModeSwitch';
import { NumberField } from './NumberField';
import { DEFAULT_CUSTOM_COLOR, fillOf, RedactFillFields, styleOf, type RedactStyle } from './RedactFillFields';
import { useEdits } from './useEdits';
import { pointAt, usePhoto, type Photo } from './usePhoto';

type Mode = 'box' | 'stroke';

const MODES: ReadonlyArray<{ id: Mode; title: string; desc: string }> = [
  { id: 'box', title: '框選', desc: '拉出方框，之後還能移動與調整' },
  { id: 'stroke', title: '塗抹', desc: '用筆刷塗過要遮的地方' },
];
/** 在畫面上拖曳不到這個距離，視為點一下。 */
const MIN_DRAG = 5;

/** 遮住圖片裡的臉、號碼與個資。每一處都能調整與復原，下載時才真正畫進圖片。 */
export default function RedactWorkbench() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLSpanElement>(null);
  const drawing = useRef<{ pointer: number; start: Point; clientX: number; clientY: number; item: Redaction } | null>(null);
  const focusNext = useRef(false);
  const { items, shown, draft, setDraft, current, commit: record, ...edits } = useEdits<Redaction>();
  const { photo, busy, error, clearError, load, save } = usePhoto(canvas, () => {
    edits.reset();
    setZoom('100');
    setPanning(false);
  });
  const [mode, setMode] = useState<Mode>('box');
  const [style, setStyle] = useState<RedactStyle>('black');
  const [color, setColor] = useState(DEFAULT_CUSTOM_COLOR);
  const [brush, setBrush] = useState(5);
  const [zoom, setZoom] = useState('100');
  const [panning, setPanning] = useState(false);

  const currentBox = current?.shape === 'box' ? current.box : null;
  const fill = fillOf(style, color);
  /** 筆刷半徑，以圖片短邊的百分比調整，大圖小圖的手感才一樣。 */
  const radius = photo ? Math.max(2, (Math.min(photo.width, photo.height) * brush) / 200) : 0;
  const locked = busy !== null || draft !== null;

  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d', { willReadFrequently: true });
    if (!photo || !ctx) return;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.drawImage(photo.preview, 0, 0);
    drawRedactions(ctx, shown, photo.preview.width / photo.width);
  }, [photo, items, draft]);

  // 用 layout effect：一般的 effect 會晚一拍，上一次更新留下的可能先把這次的要求用掉，焦點就不會移過去。
  useLayoutEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    stage.current?.querySelector<HTMLElement>('.redact-box--on')?.focus();
  }, [items]);

  function commit(next: readonly Redaction[]) {
    record(next);
    clearError();
  }

  function select(item: Redaction) {
    edits.select(item.id);
    setStyle(styleOf(item.fill));
    if (item.fill.kind === 'color' && styleOf(item.fill) === 'custom') setColor(item.fill.color);
  }

  function restyle(next: RedactStyle, nextColor: string) {
    setStyle(next);
    setColor(nextColor);
    if (!current) return;
    edits.replace({ ...current, fill: fillOf(next, nextColor) }, 'fill');
  }

  function addBox({ width, height }: Photo) {
    const side = Math.min(width, height) * 0.3;
    const id = edits.newId();
    commit([...items, { id, fill, shape: 'box', box: { x: (width - side) / 2, y: (height - side) / 2, width: side, height: side } }]);
    edits.select(id);
    focusNext.current = true;
  }

  function begin(event: PointerEvent<HTMLCanvasElement>) {
    if (!photo || locked || panning || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const start = pointAt(event, event.currentTarget, photo);
    const id = edits.newId();
    const item: Redaction = mode === 'box'
      ? { id, fill, shape: 'box', box: { ...start, width: 0, height: 0 } }
      : { id, fill, shape: 'stroke', points: [start], radius };
    drawing.current = { pointer: event.pointerId, start, clientX: event.clientX, clientY: event.clientY, item };
    edits.select(null);
    if (mode === 'stroke') setDraft(item);
  }

  function follow(event: PointerEvent<HTMLCanvasElement>) {
    if (!photo) return;
    const at = pointAt(event, event.currentTarget, photo);
    const marker = cursor.current!;
    marker.hidden = mode !== 'stroke' || panning;
    marker.style.setProperty('--brush-x', `${(100 * at.x) / photo.width}%`);
    marker.style.setProperty('--brush-y', `${(100 * at.y) / photo.height}%`);
    marker.style.setProperty('--brush-diameter', `${(200 * radius) / photo.width}%`);
    const active = drawing.current;
    if (!active || active.pointer !== event.pointerId) return;
    const { item } = active;
    active.item = item.shape === 'box' ? { ...item, box: boxBetween(active.start, at) } : { ...item, points: [...item.points, at] };
    setDraft(active.item);
  }

  function finish(event: PointerEvent<HTMLCanvasElement>) {
    const active = drawing.current;
    if (!active || active.pointer !== event.pointerId) return;
    drawing.current = null;
    setDraft(null);
    const { item } = active;
    if (item.shape === 'stroke') {
      commit([...items, item]);
      return;
    }
    // 沒有拉開就放開：只是取消選取，不留下看不見的小框。
    if (Math.hypot(event.clientX - active.clientX, event.clientY - active.clientY) < MIN_DRAG) return;
    const { x, y } = item.box;
    const box = moveBox({ ...item.box, width: Math.max(item.box.width, minWidth(photo!, null)), height: Math.max(item.box.height, minHeight(photo!, null)) }, x, y, photo!);
    commit([...items, { ...item, box }]);
    edits.select(item.id);
  }

  function resize(patch: Partial<Box>) {
    if (current?.shape !== 'box' || !photo) return;
    const { x, y } = current.box;
    edits.replace({ ...current, box: moveBox({ ...current.box, ...patch }, x, y, photo) }, 'size');
  }

  return (
    <>
      <Hero tool="redact">遮住臉、車牌、地址與號碼。被遮的內容不會留在下載的圖片裡，拍攝地點等隱私資訊也會一併清除。</Hero>
      <FilePicker what="圖片" accept={PHOTO_ACCEPT} formats={PHOTO_FORMATS}
        limits={`${PHOTO_LIMITS}，照原尺寸輸出`} maxBytes={PHOTO_MAX_BYTES}
        disabled={locked} current={photo?.name} onFiles={([file]) => void load(file)} />
      <section className="panel retouch-panel" aria-label="圖片打碼" hidden={!photo}>
        {photo && (
          <>
            <ModeSwitch label="選取方式" modes={MODES} value={mode} disabled={locked} onChange={(next) => {
              setMode(next);
              edits.select(null);
            }} />
            <div className="field-grid">
              <RedactFillFields id="redact-color" label={currentBox ? '選取方框的遮蓋方式' : '遮蓋方式'} style={style} color={color} disabled={locked} onChange={restyle} />
              {mode === 'stroke' && (
                <label className="field">
                  <span className="field__label">筆刷大小：{brush}%</span>
                  <input type="range" min={1} max={30} value={brush} disabled={locked} onChange={(event) => setBrush(event.currentTarget.valueAsNumber)} />
                </label>
              )}
              <label className="field">
                <span className="field__label">顯示比例</span>
                <select className="field__input" value={zoom} disabled={locked} onChange={(event) => {
                  setZoom(event.currentTarget.value);
                  setPanning(false);
                }}>
                  <option value="100">完整顯示</option>
                  <option value="150">150%</option>
                  <option value="200">200%</option>
                </select>
              </label>
            </div>
            <div className="retouch-actions">
              {zoom !== '100' && <button type="button" className="btn btn--secondary" disabled={locked} aria-pressed={panning}
                onClick={() => setPanning(!panning)}>移動畫面</button>}
              {mode === 'box' && <button type="button" className="btn btn--secondary" disabled={locked} onClick={() => addBox(photo)}>加入方框</button>}
              {mode === 'box' && <button type="button" className="btn btn--secondary" disabled={locked || !currentBox} onClick={() => edits.remove(current!.id)}>刪除方框</button>}
              <button type="button" className="btn btn--secondary" disabled={locked || !edits.canUndo} onClick={edits.undo}>復原</button>
              <button type="button" className="btn btn--secondary" disabled={locked || !edits.canRedo} onClick={edits.redo}>重做</button>
              <button type="button" className="btn btn--ghost" disabled={locked || !items.length} onClick={edits.clear}>清空</button>
            </div>
          </>
        )}
        <div className="retouch-viewport redact-viewport" hidden={!photo}>
          <div ref={stage} className={`retouch-stage ${mode === 'stroke' || panning ? 'redact-stage--through' : ''}`} data-zoom={zoom} data-panning={panning}
            style={photo ? { '--photo-ratio': photo.width / photo.height } as CSSProperties : undefined}>
            <canvas ref={canvas} className="retouch-image" aria-label="圖片打碼畫布"
              onPointerDown={begin} onPointerMove={follow} onPointerUp={finish} onPointerCancel={finish}
              onPointerLeave={() => { cursor.current!.hidden = true; }} />
            {photo && shown.map((item, index) => item.shape === 'box' && (
              <AdjustableBox key={item.id} className={`redact-box ${item === current ? 'redact-box--on' : ''}`}
                label={`第 ${index + 1} 處，可用方向鍵移動，按 Delete 刪除`} box={item.box} image={photo}
                handles={item === current && mode === 'box' ? CORNERS : []}
                onSelect={() => select(item)} onChange={(box) => setDraft({ ...item, box })}
                onSettle={(box) => {
                  setDraft(null);
                  const before = items.find(({ id }) => id === item.id);
                  if (before?.shape === 'box' && before.box !== box) edits.replace({ ...item, box }, 'box');
                }}
                onDelete={() => edits.remove(item.id)} />
            ))}
            <span ref={cursor} className="retouch-cursor" aria-hidden="true" hidden />
          </div>
        </div>
        {/* 放在圖片下面，選取方框時圖片才不會跳動。 */}
        {photo && currentBox && (
          <div className="field-grid redact-size">
            <NumberField id="redact-width" label="方框寬（px）" value={roundBox(currentBox, photo).width} min={Math.ceil(minWidth(photo, null))}
              max={photo.width} onChange={(width) => resize({ width })} />
            <NumberField id="redact-height" label="方框高（px）" value={roundBox(currentBox, photo).height} min={Math.ceil(minHeight(photo, null))}
              max={photo.height} onChange={(height) => resize({ height })} />
          </div>
        )}
      </section>
      {photo || busy ? (
        <ActionBar error={error} status={busy === 'load' ? '正在開啟圖片…' : busy ? '正在產生圖片…'
          : items.length ? `已遮 ${items.length} 處，輸出 ${photo!.width} × ${photo!.height} px` : '還沒有遮任何地方，請在圖片上拖曳'}>
          {photo && items.length > 0 && <ContinueButton disabled={locked}
            onUse={(deliver) => void save('redacted', (ctx) => drawRedactions(ctx, items, 1), deliver)} />}
          <button type="button" className="btn btn--primary" disabled={locked || !photo || !items.length}
            onClick={() => void save('redacted', (ctx) => drawRedactions(ctx, items, 1))}>下載 {photo ? formatName(photo.type) : '圖片'}</button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
