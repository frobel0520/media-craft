import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { drawAnnotations, type LineStyle } from '../lib/annotate';
import type { Size } from '../lib/crop-box';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { isSheer, straighten, type PdfDrawing } from '../lib/pdf-drawing';
import { enlargeFor } from '../lib/pdf-fill';
import { PDF_STAMP_MAX_BYTES } from '../lib/pdf-limits';
import { pickText, type TextRun } from '../lib/pdf-text-pick';
import type { Point } from '../lib/retouch';
import type { Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { moveRadio } from './ModeSwitch';
import { PdfPageStage, type PageOnStage } from './PdfPageStage';
import { useEntry, usePresets } from './ToolPane';
import { AnnotationFrames, stretchShape, useAnnotating } from './useAnnotating';
import { useEdits } from './useEdits';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

type Shape = Exclude<PdfDrawing['kind'], 'lines'>;
type Tool = LineStyle | Shape | 'select';

const TOOLS: ReadonlyArray<{ id: Tool; label: string; hint: string }> = [
  { id: 'highlight', label: '畫重點', hint: '從第一個字拖曳到最後一個字，顏色會自動對齊文字，可以一次選好幾行。字太小時，先用「顯示比例」放大。' },
  { id: 'underline', label: '底線', hint: '從第一個字拖曳到最後一個字，底線會自動對齊文字。' },
  { id: 'strike', label: '刪除線', hint: '從第一個字拖曳到最後一個字，劃掉不要的文字。' },
  { id: 'marker', label: '螢光筆', hint: '在頁面上直接塗，掃描檔也能用。差不多是直線時會自動拉直。' },
  { id: 'pen', label: '畫筆', hint: '在頁面上直接畫或寫字；用手寫筆比較順。' },
  { id: 'arrow', label: '箭頭', hint: '從起點拖曳到要指的地方。' },
  { id: 'box', label: '方框', hint: '拖曳框出重點。' },
  { id: 'ring', label: '圓圈', hint: '拖曳圈出重點。' },
  { id: 'select', label: '選取', hint: '點一下記號就能改顏色、移動或刪除；拖曳空白處可以移動放大後的頁面。' },
];
const LINE_NAMES: Record<LineStyle, string> = { highlight: '畫重點', underline: '底線', strike: '刪除線' };
const NAMES: Record<Shape, string> = { marker: '螢光筆', pen: '畫筆', arrow: '箭頭', box: '方框', ring: '圓圈' };
const nameOf = (item: PdfDrawing) => (item.kind === 'lines' ? LINE_NAMES[item.style] : NAMES[item.kind]);

const SHEER_COLORS = [
  { value: '#ffe14d', label: '黃色' }, { value: '#a4ea8f', label: '綠色' }, { value: '#9ad8ff', label: '藍色' }, { value: '#ffb3d4', label: '粉紅色' }, { value: '#ffc78a', label: '橘色' },
];
const LINE_COLORS = [
  { value: '#d32f2f', label: '紅色' }, { value: '#1a4fd6', label: '藍色' }, { value: '#1e8a3e', label: '綠色' }, { value: '#111111', label: '黑色' },
];
type Group = 'sheer' | 'line';
const groupOf = (tool: Tool): Group => (tool === 'highlight' || tool === 'marker' ? 'sheer' : 'line');
/** 單位是點。 */
const SIZES = { marker: { label: '筆刷粗細', min: 4, max: 40, step: 1 }, line: { label: '線條粗細', min: 0.5, max: 12, step: 0.5 } };

/** 這一頁上的記號。螢光筆和頁面的顏色相乘，黑字才不會變淡，和輸出一樣；WebKit 的 CSS 混色不可靠，所以連頁面一起畫在畫布上。 */
function DrawingOverlay({ items, on: { width, height, scale, url }, sheet }: { items: readonly PdfDrawing[]; on: PageOnStage & { url: string }; sheet: Size }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [paper, setPaper] = useState<HTMLImageElement | null>(null);

  useEffect(() => {
    let stale = false;
    const image = new Image();
    image.src = url;
    image.decode().then(() => { if (!stale) setPaper(image); }, () => undefined);
    return () => { stale = true; };
  }, [url]);

  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    const sheer = items.filter(isSheer);
    if (sheer.length && paper) {
      ctx.drawImage(paper, 0, 0, width, height);
      ctx.globalCompositeOperation = 'multiply';
      // 顏色已經相乘，不必再變透明。
      drawAnnotations(ctx, sheer, sheet, scale, true);
      ctx.globalCompositeOperation = 'source-over';
    }
    drawAnnotations(ctx, items.filter((item) => !isSheer(item)), sheet, scale);
  });
  return <canvas ref={canvas} className="pdf-stage__overlay" width={width} height={height} aria-hidden="true" />;
}

/** 在 PDF 上畫重點、底線與記號。 */
export function PdfDraw() {
  const editor = usePdfEditor();
  const { source, page, loading, saving, progress, status, error } = editor;
  const edits = useEdits<PdfDrawing>();
  const { items, draft, commit } = edits;
  const [tool, setTool] = useState<Tool>('highlight');
  const [colors, setColors] = useState<Record<Group, string>>({ sheer: SHEER_COLORS[0].value, line: LINE_COLORS[0].value });
  const [sizes, setSizes] = useState({ marker: 14, line: 2 });
  const [fixed, setFixed] = useState(false);
  const [zoom, setZoom] = useState(1);
  /** 目前這一頁的大小（單位是點）與文字的位置。 */
  const [sheet, setSheet] = useState<{ page: number; size: Size } | null>(null);
  const [text, setText] = useState<{ page: number; runs: TextRun[] } | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);

  const busy = loading || saving;
  const locked = busy || draft !== null;

  function choose(next: Tool) {
    setTool(next);
    edits.select(null);
  }

  useEntry(locked, usePresets({ highlight: () => choose('highlight'), pen: (on) => choose(on ? 'pen' : 'highlight') }, source !== null));

  const size = sheet?.page === page ? sheet.size : null;
  const runs = text?.page === page ? text.runs : null;
  const shown = edits.shown.filter((item) => item.page === page);
  const current = edits.current?.page === page ? edits.current : undefined;
  /** 紙張很大時，同樣的粗細也要跟著放大。 */
  const enlarge = size ? enlargeFor(size) : 1;
  const style = tool === 'highlight' || tool === 'underline' || tool === 'strike' ? tool : null;
  const group = current ? (isSheer(current) ? 'sheer' : 'line') : tool === 'select' ? null : groupOf(tool);
  const brush = current ? (current.kind === 'lines' ? null : current.kind === 'marker' ? 'marker' : 'line')
    : tool === 'select' || style ? null : tool === 'marker' ? 'marker' : 'line';
  const color = current?.color ?? (group && colors[group]);
  const thickness = brush && (current ? Math.round((current.size / enlarge) * 10) / 10 : sizes[brush]);

  // 改過之後，先前「已下載」的說明不再適用。
  useEffect(() => editor.touch(), [items, fixed]);

  useEffect(() => {
    if (!source) return;
    let stale = false;
    source.preview.text(page).then((found) => { if (!stale) setText({ page, runs: found }); }, () => { if (!stale) setText({ page, runs: [] }); });
    return () => { stale = true; };
  }, [source, page]);

  function create(at: Point): PdfDrawing {
    const base = { id: edits.newId(), page, color: colors[groupOf(tool)], size: sizes[tool === 'marker' ? 'marker' : 'line'] * enlarge };
    if (style) return { ...base, kind: 'lines', style, boxes: [] };
    if (tool === 'arrow') return { ...base, kind: tool, from: at, to: at };
    if (tool === 'box' || tool === 'ring') return { ...base, kind: tool, box: { ...at, width: 0, height: 0 } };
    return { ...base, kind: tool === 'marker' ? 'marker' : 'pen', points: [at] };
  }

  const annotating = useAnnotating<PdfDrawing>({
    surface, viewport: frame, image: size, items: shown, edits, locked, tool, create,
    stretch: (item, start, at) => (item.kind === 'lines' ? { ...item, boxes: pickText(runs ?? [], start, at) } : stretchShape(item, start, at)),
    settle(item) {
      if (item.kind === 'lines') return item.boxes.length ? item : null;
      return item.kind === 'marker' ? { ...item, points: straighten(item.points, item.size) } : item;
    },
  });

  function restyle(patch: { color?: string; thickness?: number }) {
    if (patch.color && group) setColors({ ...colors, [group]: patch.color });
    if (patch.thickness && brush) setSizes({ ...sizes, [brush]: patch.thickness });
    if (!current) return;
    edits.replace({ ...current, color: patch.color ?? current.color, size: patch.thickness ? patch.thickness * enlarge : current.size }, patch.color ? 'color' : 'size');
  }

  /** 用鍵盤也能加箭頭、方框與圓圈，再用方向鍵調整。 */
  function add() {
    if (!size) return;
    const reach = Math.min(size.width, size.height) * 0.12;
    const [x, y] = [size.width / 2, size.height / 2];
    const item = create({ x: x - reach, y: y + reach });
    annotating.add(item.kind === 'arrow' ? { ...item, to: { x: x + reach, y: y - reach } }
      : { ...item, box: { x: x - reach, y: y - reach / 2, width: reach * 2, height: reach } } as PdfDrawing);
  }

  /** 整頁的文字一次畫上，也讓不能拖曳的人用得到。 */
  function markAll() {
    if (!style || !runs?.length || !size) return;
    const { box } = runs[runs.length - 1];
    const boxes = pickText(runs, { x: runs[0].box.x, y: runs[0].box.y }, { x: box.x + box.width, y: box.y + box.height });
    commit([...items, { ...create({ x: 0, y: 0 }), kind: 'lines', style, boxes } as PdfDrawing]);
  }

  function download(from: PdfSource, deliver?: Deliver) {
    edits.select(null);
    void editor.download(from, { suffix: 'marked', failed: '無法畫上記號', done: `已下載，共畫了 ${items.length} 處`, deliver },
      () => ({ type: 'draw', file: from.file, items: [...items], fixed }));
  }

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={locked} current={source ? `${source.file.name}（${source.preview.pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file, () => {
          edits.reset();
          setSheet(null);
          setText(null);
        })} />
      {source && (
        <section className="panel pdf-editor" aria-label="畫重點與標註" aria-busy={busy}>
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，畫上記號後簽章會失效。</p>}
          <div className="transform-toolbar" role="radiogroup" aria-label="要畫的記號" onKeyDown={moveRadio}>
            {TOOLS.map(({ id, label }) => (
              <button key={id} type="button" role="radio" aria-checked={tool === id} tabIndex={tool === id ? 0 : -1} disabled={locked}
                className={`btn btn--compact ${tool === id ? 'btn--secondary btn--active' : 'btn--ghost'}`}
                onClick={() => choose(id)}>{label}</button>
            ))}
          </div>
          {style && runs?.length === 0
            ? <p className="field__hint" role="status">這一頁沒有可以對齊的橫排文字，可能是掃描檔。請改用「螢光筆」直接塗。</p>
            : <p className="field__hint">{TOOLS.find(({ id }) => id === tool)!.hint}</p>}
          <div className="transform-toolbar">
            <button type="button" className="btn btn--secondary" disabled={locked || !current} onClick={() => edits.remove(current!.id)}>刪除</button>
            <button type="button" className="btn btn--secondary" disabled={locked || !edits.canUndo} onClick={edits.undo}>復原</button>
            <button type="button" className="btn btn--secondary" disabled={locked || !edits.canRedo} onClick={edits.redo}>重做</button>
            <button type="button" className="btn btn--ghost" disabled={locked || !items.length} onClick={edits.clear}>清空</button>
          </div>
          {/* 設定放在頁面旁邊或下面，選取不同的記號時頁面才不會跳動。 */}
          <div className="annotate-columns">
            <PdfPageStage preview={source.preview} page={page} disabled={locked} zoom={zoom} frame={frame}
              onShow={(index, { width, height, scale }) => setSheet({ page: index, size: { width: width / scale, height: height / scale } })}
              onPage={(next) => {
                editor.setPage(next);
                edits.select(null);
              }}>
              {(on) => size && (
                <>
                  <DrawingOverlay key={on.url} items={shown} on={on} sheet={size} />
                  <div ref={surface} className="pdf-draw-layer" data-tool={style ? 'text' : tool} role="img" aria-label={`第 ${page + 1} 頁的記號`} {...annotating.pointer} />
                  <AnnotationFrames items={shown} current={current} image={size} nameOf={nameOf} annotating={annotating} onSelect={edits.select} />
                </>
              )}
            </PdfPageStage>
            <div className="annotate-settings">
              {current && <p className="field__hint">正在調整選取的{nameOf(current)}</p>}
              <div className="field-grid">
                {group && (
                  <div className="field">
                    <span className="field__label">顏色</span>
                    <div className="annotate-colors" role="radiogroup" aria-label="顏色" onKeyDown={moveRadio}>
                      {(group === 'sheer' ? SHEER_COLORS : LINE_COLORS).map(({ value, label }) => (
                        <button key={value} type="button" role="radio" aria-checked={color === value} aria-label={label} title={label} disabled={locked}
                          tabIndex={color === value ? 0 : -1} className="annotate-color" style={{ '--swatch': value } as CSSProperties} onClick={() => restyle({ color: value })} />
                      ))}
                    </div>
                  </div>
                )}
                {brush && thickness && (
                  <label className="field">
                    <span className="field__label">{SIZES[brush].label}：{thickness} 點</span>
                    <input type="range" min={SIZES[brush].min} max={SIZES[brush].max} step={SIZES[brush].step} value={thickness} disabled={locked}
                      onChange={(event) => restyle({ thickness: event.currentTarget.valueAsNumber })} />
                  </label>
                )}
                {(tool === 'arrow' || tool === 'box' || tool === 'ring') && <button type="button" className="btn btn--secondary" disabled={locked || !size} onClick={add}>加入{NAMES[tool]}</button>}
                {style && <button type="button" className="btn btn--secondary" disabled={locked || !runs?.length} onClick={markAll}>整頁文字都畫</button>}
                <label className="field">
                  <span className="field__label">顯示比例</span>
                  <select className="field__input" value={zoom} disabled={locked} onChange={(event) => setZoom(Number(event.currentTarget.value))}>
                    <option value={1}>完整顯示</option>
                    <option value={1.5}>150%</option>
                    <option value={2}>200%</option>
                    <option value={3}>300%</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">下載後的記號</span>
                  <select className="field__input" value={fixed ? 'fixed' : 'notes'} disabled={locked} onChange={(event) => setFixed(event.currentTarget.value === 'fixed')}>
                    <option value="notes">可以再修改或刪除</option>
                    <option value="fixed">固定在頁面上</option>
                  </select>
                  <span className="field__hint">{fixed ? '任何軟體看到的都一樣，不能再刪掉。' : '存成 PDF 註解，用支援註解的軟體能改顏色或刪掉。'}</span>
                </label>
              </div>
            </div>
          </div>
        </section>
      )}
      {source || busy ? (
        <ActionBar error={error} progress={progress} status={loading ? '正在讀取 PDF…' : saving ? '正在畫上記號…'
          : status || (items.length ? `已畫 ${items.length} 處` : '還沒有畫任何記號')}>
          {saving && <button type="button" className="btn btn--secondary" onClick={editor.cancel}>取消</button>}
          {source && items.length > 0 && <ContinueButton disabled={locked} onUse={(deliver) => download(source, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={locked || !items.length} onClick={() => download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
