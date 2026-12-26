import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { boundsOf, drawAnnotations, MAX_TEXT, type Annotation, type TextStyle } from '../lib/annotate';
import { PHOTO_ACCEPT, PHOTO_FORMATS } from '../lib/file-accept';
import { formatName } from '../lib/image-encoders';
import type { Point } from '../lib/retouch';
import { PHOTO_LIMITS, PHOTO_MAX_BYTES } from '../lib/photo-limits';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { ColorField } from './ColorField';
import { FilePicker } from './FilePicker';
import { Hero } from './Hero';
import { moveRadio } from './ModeSwitch';
import { useEntry, usePresets } from './ToolPane';
import { AnnotationFrames, useAnnotating } from './useAnnotating';
import { useEdits } from './useEdits';
import { usePhoto } from './usePhoto';

type Kind = Annotation['kind'];
type Tool = Exclude<Kind, 'lines'> | 'select';
type Look = { color: string; percent: number };
const NAMES: Record<Kind, string> = { text: '文字', arrow: '箭頭', box: '方框', ring: '圓圈', marker: '螢光筆', pen: '畫筆', lines: '文字記號' };
const TOOLS: ReadonlyArray<{ id: Tool; label: string; hint: string }> = [
  { id: 'text', label: '文字', hint: '點一下圖片選位置，再輸入文字。文字可以拖曳移動，拖曳角落改大小。' },
  { id: 'arrow', label: '箭頭', hint: '在圖片上從起點拖曳到要指的地方。' },
  { id: 'box', label: '方框', hint: '在圖片上拖曳，框出重點。' },
  { id: 'ring', label: '圓圈', hint: '在圖片上拖曳，圈出重點。' },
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
/** 在圖片上加文字、箭頭、方框、圓圈與手繪。每一個標註都能再調整，下載時才真正畫進圖片。 */
export default function AnnotateWorkbench() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const textInput = useRef<HTMLTextAreaElement>(null);
  const edits = useEdits<Annotation>();
  const { items, shown, draft, current, commit } = edits;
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

  function choose(next: Tool) {
    setTool(next);
    edits.select(null);
  }

  useEntry(busy !== null || draft !== null, usePresets({ text: () => choose('text'), arrow: (on) => choose(on ? 'arrow' : 'text') }, photo !== null));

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

  function create(at: Point): Annotation {
    const base = styleOf(tool as Exclude<Tool, 'select'>);
    if (tool === 'arrow') return { ...base, kind: tool, from: at, to: at };
    if (tool === 'box' || tool === 'ring') return { ...base, kind: tool, box: { ...at, width: 0, height: 0 } };
    return { ...base, kind: tool === 'marker' ? 'marker' : 'pen', points: [at] };
  }

  const annotating = useAnnotating({
    surface: canvas, viewport, image: photo, items: shown, edits, locked, tool, create,
    onPlace(at) {
      setTextAt(at);
      textInput.current?.focus();
    },
  });

  /** 用鍵盤也能加箭頭、方框與圓圈，再用方向鍵調整。 */
  function add() {
    if (!photo) return;
    const { width, height } = photo;
    const reach = short * 0.15;
    const [x, y] = [width / 2, height / 2];
    annotating.add(tool === 'arrow'
      ? { ...styleOf('arrow'), kind: 'arrow', from: { x: x - reach, y: y + reach }, to: { x: x + reach, y: y - reach } }
      : { ...styleOf('box'), kind: tool === 'ring' ? 'ring' : 'box', box: { x: x - reach, y: y - reach, width: reach * 2, height: reach * 2 } });
  }

  function snapText(top: boolean) {
    if (current?.kind !== 'text' || !photo) return;
    const { height } = boundsOf(current, photo);
    const gap = photo.height * 0.03 + height / 2;
    edits.replace({ ...current, at: { x: photo.width / 2, y: top ? gap : photo.height - gap } }, 'snap');
  }

  return (
    <>
      <Hero tool="annotate">在截圖或照片上加文字、箭頭、方框、圓圈與螢光筆，也能做迷因圖。加上去的都能再移動與修改，輸出時清除拍攝地點等隱私資訊。</Hero>
      <FilePicker what="圖片" accept={PHOTO_ACCEPT} formats={PHOTO_FORMATS}
        limits={`${PHOTO_LIMITS}，照原尺寸輸出`} maxBytes={PHOTO_MAX_BYTES}
        disabled={locked} current={photo?.name} onFiles={([file]) => void load(file)} />
      <section className="panel retouch-panel" aria-label="圖片加文字與標註" hidden={!photo}>
        {photo && (
          <>
            <div className="transform-toolbar" role="radiogroup" aria-label="要加的標註" onKeyDown={moveRadio}>
              {TOOLS.map(({ id, label }) => (
                <button key={id} type="button" role="radio" aria-checked={tool === id} tabIndex={tool === id ? 0 : -1} disabled={locked}
                  className={`btn btn--compact ${tool === id ? 'btn--secondary btn--active' : 'btn--ghost'}`}
                  onClick={() => choose(id)}>{label}</button>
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
              <canvas ref={canvas} className="retouch-image" aria-label="標註畫布" {...annotating.pointer} />
              {photo && <AnnotationFrames items={shown} current={current} image={photo} nameOf={(item) => (item.kind === 'text' ? item.text : NAMES[item.kind])}
                annotating={annotating} onSelect={edits.select} />}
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
                {(tool === 'arrow' || tool === 'box' || tool === 'ring') && <button type="button" className="btn btn--secondary" disabled={locked} onClick={add}>加入{NAMES[tool]}</button>}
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
