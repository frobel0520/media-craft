import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { minHeight, minWidth, moveBox, roundBox, type Box } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';
import { formatName } from '../lib/image-encoders';
import { boxBetween, drawRedactions, redactedName, type MosaicLevel, type RedactFill, type Redaction } from '../lib/redact';
import type { Point } from '../lib/retouch';
import { readPhoto, RETOUCH_MAX_BYTES } from '../lib/retouch-canvas';
import { ActionBar } from './ActionBar';
import { AdjustableBox, CORNERS } from './AdjustableBox';
import { ColorField } from './ColorField';
import { FilePicker } from './FilePicker';
import { ModeSwitch } from './ModeSwitch';
import { NumberField } from './NumberField';

type Mode = 'box' | 'stroke';
type Style = 'black' | 'white' | 'custom' | MosaicLevel;
type Photo = { name: string; type: string; width: number; height: number; bitmap: ImageBitmap; preview: HTMLCanvasElement };

const MODES: ReadonlyArray<{ id: Mode; title: string; desc: string }> = [
  { id: 'box', title: '框選', desc: '拉出方框，之後還能移動與調整' },
  { id: 'stroke', title: '塗抹', desc: '用筆刷塗過要遮的地方' },
];
const STYLES: ReadonlyArray<{ id: Style; label: string }> = [
  { id: 'black', label: '黑色色塊' },
  { id: 'white', label: '白色色塊' },
  { id: 'custom', label: '自訂顏色色塊' },
  { id: 'fine', label: '馬賽克（細）' },
  { id: 'medium', label: '馬賽克（中）' },
  { id: 'coarse', label: '馬賽克（粗）' },
];
const SOLID: Partial<Record<Style, string>> = { black: '#000000', white: '#ffffff' };
/** 預覽的最長邊；下載時才用原尺寸重畫。 */
const PREVIEW_SIDE = 2048;
const MAX_UNDO = 50;
/** 在畫面上拖曳不到這個距離，視為點一下。 */
const MIN_DRAG = 5;

const isMosaic = (style: Style): style is MosaicLevel => style === 'fine' || style === 'medium' || style === 'coarse';
const styleOf = (fill: RedactFill): Style => (fill.kind === 'mosaic' ? fill.level
  : fill.color === SOLID.black ? 'black' : fill.color === SOLID.white ? 'white' : 'custom');

/** 遮住圖片裡的臉、號碼與個資。每一處都能調整與復原，下載時才真正畫進圖片。 */
export default function RedactWorkbench() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLSpanElement>(null);
  const drawing = useRef<{ pointer: number; start: Point; clientX: number; clientY: number; item: Redaction } | null>(null);
  const nextId = useRef(0);
  const ticket = useRef(0);
  const open = useRef<ImageBitmap | null>(null);
  /** 連續調整同一項時只記一次，復原才不用按很多下。 */
  const lastChange = useRef('');
  const focusNext = useRef(false);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [items, setItems] = useState<readonly Redaction[]>([]);
  const [past, setPast] = useState<ReadonlyArray<readonly Redaction[]>>([]);
  const [future, setFuture] = useState<ReadonlyArray<readonly Redaction[]>>([]);
  /** 正在拉、塗或拖曳的那一處，放開後才算數。 */
  const [draft, setDraft] = useState<Redaction | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>('box');
  const [style, setStyle] = useState<Style>('black');
  const [color, setColor] = useState('#1a73e8');
  const [brush, setBrush] = useState(5);
  const [zoom, setZoom] = useState('100');
  const [panning, setPanning] = useState(false);
  const [busy, setBusy] = useState<'load' | 'export' | null>(null);
  const [error, setError] = useState('');

  const shown = draft ? (items.some(({ id }) => id === draft.id) ? items.map((item) => (item.id === draft.id ? draft : item)) : [...items, draft]) : items;
  const current = shown.find(({ id }) => id === selected);
  const currentBox = current?.shape === 'box' ? current.box : null;
  const fill: RedactFill = isMosaic(style) ? { kind: 'mosaic', level: style } : { kind: 'color', color: SOLID[style] ?? color };
  /** 筆刷半徑，以圖片短邊的百分比調整，大圖小圖的手感才一樣。 */
  const radius = photo ? Math.max(2, (Math.min(photo.width, photo.height) * brush) / 200) : 0;
  const locked = busy !== null || draft !== null;

  useEffect(() => () => {
    ticket.current++;
    open.current?.close();
  }, []);

  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d', { willReadFrequently: true });
    if (!photo || !ctx) return;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.drawImage(photo.preview, 0, 0);
    drawRedactions(ctx, shown, photo.preview.width / photo.width);
  }, [photo, items, draft]);

  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    stage.current?.querySelector<HTMLElement>('.redact-box--on')?.focus();
  }, [items]);

  function commit(next: readonly Redaction[], change = '') {
    if (!change || change !== lastChange.current) setPast([...past, items].slice(-MAX_UNDO));
    lastChange.current = change;
    setItems(next);
    setFuture([]);
    setError('');
  }

  function step(back: boolean) {
    const [from, to] = back ? [past, future] : [future, past];
    const next = from.at(-1);
    if (!next) return;
    lastChange.current = '';
    (back ? setPast : setFuture)(from.slice(0, -1));
    (back ? setFuture : setPast)([...to, items]);
    setItems(next);
    if (!next.some(({ id }) => id === selected)) setSelected(null);
  }

  const replace = (next: Redaction, change: string) => commit(items.map((item) => (item.id === next.id ? next : item)), `${change}${next.id}`);

  function select(item: Redaction) {
    lastChange.current = '';
    setSelected(item.id);
    setStyle(styleOf(item.fill));
    if (item.fill.kind === 'color' && styleOf(item.fill) === 'custom') setColor(item.fill.color);
  }

  function restyle(next: Style, nextColor = color) {
    setStyle(next);
    setColor(nextColor);
    if (!current) return;
    replace({ ...current, fill: isMosaic(next) ? { kind: 'mosaic', level: next } : { kind: 'color', color: SOLID[next] ?? nextColor } }, 'fill');
  }

  function remove(id: number) {
    commit(items.filter((item) => item.id !== id));
    setSelected(null);
  }

  function addBox({ width, height }: Photo) {
    const side = Math.min(width, height) * 0.3;
    const id = ++nextId.current;
    commit([...items, { id, fill, shape: 'box', box: { x: (width - side) / 2, y: (height - side) / 2, width: side, height: side } }]);
    setSelected(id);
    focusNext.current = true;
  }

  async function load(file: File) {
    const mine = ++ticket.current;
    setBusy('load');
    setError('');
    try {
      const { bitmap, type } = await readPhoto(file);
      if (mine !== ticket.current) {
        bitmap.close();
        return;
      }
      open.current?.close();
      open.current = bitmap;
      const { width, height } = bitmap;
      const scale = Math.min(1, PREVIEW_SIDE / Math.max(width, height));
      const preview = document.createElement('canvas');
      canvas.current!.width = preview.width = Math.max(1, Math.round(width * scale));
      canvas.current!.height = preview.height = Math.max(1, Math.round(height * scale));
      const ctx = preview.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, preview.width, preview.height);
      setPhoto({ name: file.name, type, width, height, bitmap, preview });
      setItems([]);
      setPast([]);
      setFuture([]);
      setSelected(null);
      setZoom('100');
      setPanning(false);
    } catch (failure) {
      if (mine === ticket.current) setError(errorMessage(failure, '無法開啟圖片'));
    } finally {
      if (mine === ticket.current) setBusy(null);
    }
  }

  function pointAt(event: PointerEvent, { width, height }: Photo): Point {
    const shownAt = canvas.current!.getBoundingClientRect();
    return {
      x: Math.min(width, Math.max(0, ((event.clientX - shownAt.left) / shownAt.width) * width)),
      y: Math.min(height, Math.max(0, ((event.clientY - shownAt.top) / shownAt.height) * height)),
    };
  }

  function begin(event: PointerEvent<HTMLCanvasElement>) {
    if (!photo || locked || panning || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const start = pointAt(event, photo);
    const id = ++nextId.current;
    const item: Redaction = mode === 'box'
      ? { id, fill, shape: 'box', box: { ...start, width: 0, height: 0 } }
      : { id, fill, shape: 'stroke', points: [start], radius };
    drawing.current = { pointer: event.pointerId, start, clientX: event.clientX, clientY: event.clientY, item };
    setSelected(null);
    if (mode === 'stroke') setDraft(item);
  }

  function follow(event: PointerEvent<HTMLCanvasElement>) {
    if (!photo) return;
    const at = pointAt(event, photo);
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
    setSelected(item.id);
  }

  async function download({ name, type, width, height, bitmap }: Photo) {
    setBusy('export');
    setError('');
    const output = document.createElement('canvas');
    try {
      output.width = width;
      output.height = height;
      const ctx = output.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('無法處理這麼大的圖片，請先縮小尺寸再試');
      ctx.drawImage(bitmap, 0, 0);
      drawRedactions(ctx, items, 1);
      const blob = await new Promise<Blob | null>((resolve) => output.toBlob(resolve, type, 0.92));
      if (!blob) throw new Error('無法輸出圖片，請先縮小尺寸再試');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = redactedName(name, blob.type);
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (failure) {
      setError(errorMessage(failure, '無法輸出圖片，請重試'));
    } finally {
      output.width = output.height = 0;
      setBusy(null);
    }
  }

  function resize(patch: Partial<Box>) {
    if (current?.shape !== 'box' || !photo) return;
    const { x, y } = current.box;
    replace({ ...current, box: moveBox({ ...current.box, ...patch }, x, y, photo) }, 'size');
  }

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">圖片打碼</h1>
        <p className="hero__desc">遮住臉、車牌、地址與號碼。被遮的內容不會留在下載的圖片裡，拍攝地點等隱私資訊也會一併清除。檔案不會離開你的裝置。</p>
      </section>
      <FilePicker what="圖片" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" formats="JPEG、PNG、WebP"
        limits="最大 20 MB、2,400 萬像素，照原尺寸輸出" maxBytes={RETOUCH_MAX_BYTES}
        disabled={locked} current={photo?.name} onFiles={([file]) => void load(file)} />
      <section className="panel retouch-panel" aria-label="圖片打碼" hidden={!photo}>
        {photo && (
          <>
            <ModeSwitch label="選取方式" modes={MODES} value={mode} disabled={locked} onChange={(next) => {
              setMode(next);
              setSelected(null);
            }} />
            <div className="field-grid">
              <label className="field">
                <span className="field__label">{currentBox ? '選取方框的遮蓋方式' : '遮蓋方式'}</span>
                <select className="field__input" value={style} disabled={locked} onChange={(event) => restyle(event.currentTarget.value as Style)}>
                  {STYLES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
                {isMosaic(style) && <span className="field__hint">文字、號碼與條碼請用色塊，馬賽克有機會被還原。</span>}
              </label>
              {style === 'custom' && <ColorField id="redact-color" label="顏色" value={color} disabled={locked} onChange={(next) => restyle('custom', next)} />}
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
              {mode === 'box' && <button type="button" className="btn btn--secondary" disabled={locked || !currentBox} onClick={() => remove(selected!)}>刪除方框</button>}
              <button type="button" className="btn btn--secondary" disabled={locked || !past.length} onClick={() => step(true)}>復原</button>
              <button type="button" className="btn btn--secondary" disabled={locked || !future.length} onClick={() => step(false)}>重做</button>
              <button type="button" className="btn btn--ghost" disabled={locked || !items.length} onClick={() => {
                commit([]);
                setSelected(null);
              }}>清空</button>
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
              <AdjustableBox key={item.id} className={`redact-box ${item.id === selected ? 'redact-box--on' : ''}`}
                label={`第 ${index + 1} 處，可用方向鍵移動，按 Delete 刪除`} box={item.box} image={photo}
                handles={item.id === selected && mode === 'box' ? CORNERS : []}
                onSelect={() => select(item)} onChange={(box) => setDraft({ ...item, box })}
                onSettle={(box) => {
                  setDraft(null);
                  const before = items.find(({ id }) => id === item.id);
                  if (before?.shape === 'box' && before.box !== box) replace({ ...item, box }, 'box');
                }}
                onDelete={() => remove(item.id)} />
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
          <button type="button" className="btn btn--primary" disabled={locked || !photo || !items.length}
            onClick={() => void download(photo!)}>下載 {photo ? formatName(photo.type) : '圖片'}</button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
