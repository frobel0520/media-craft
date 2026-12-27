import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { moveBox, type Box, type Size } from '../lib/crop-box';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import {
  DATE_FORMATS, drawFilled, enlargeFor, FILL_MAX_TEXT, layoutFilled, reshapeFilled, toStamps, writeDate, type DateFormat, type Filled, type Sign,
} from '../lib/pdf-fill';
import { PDF_STAMP_MAX_BYTES } from '../lib/pdf-limits';
import type { Point } from '../lib/retouch';
import type { Deliver } from '../lib/save-file';
import { INK_COLORS } from '../lib/signature';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { AdjustableBox, CORNERS } from './AdjustableBox';
import { FilePicker } from './FilePicker';
import { moveRadio } from './ModeSwitch';
import { NumberField } from './NumberField';
import { PdfPageStage, type PageOnStage } from './PdfPageStage';
import { useEdits } from './useEdits';
import { usePdfEditor, type PdfSource } from './usePdfEditor';
import { pointAt } from './usePhoto';

type Tool = 'text' | 'date' | Sign;

const TOOLS: ReadonlyArray<{ id: Tool; label: string; hint: string }> = [
  { id: 'text', label: '文字', hint: '點一下要填的位置，再輸入文字。填好後可以拖曳微調；字太小看不清楚時，用「顯示比例」放大頁面。' },
  { id: 'date', label: '日期', hint: '點一下要填日期的位置，會填上今天的日期，之後還能修改。' },
  { id: 'check', label: '打勾', hint: '點一下要打勾的方格，可以連續點。' },
  { id: 'cross', label: '打叉', hint: '點一下要打叉的方格，可以連續點。' },
  { id: 'ring', label: '圈選', hint: '點一下要圈的字，再拖曳四個角調整大小。' },
];
const SIGN_NAMES: Record<Sign, string> = { check: '打勾', cross: '打叉', ring: '圈選' };
const COLORS = [...INK_COLORS, { id: '#d32f2f', label: '紅色' }];
/** 新加的大小，單位是點。 */
const SIZES = { text: 12, sign: 14 };
const RING: Size = { width: 36, height: 20 };

const scaleBox = ({ x, y, width, height }: Box, by: number): Box => ({ x: x * by, y: y * by, width: width * by, height: height * by });

/** 這一頁上已經填的內容，和輸出用同一段程式畫。 */
function FillOverlay({ items, on: { width, height, scale }, sheet }: { items: readonly Filled[]; on: PageOnStage; sheet: Size }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    for (const item of items) drawFilled(ctx, item, sheet);
  });
  return <canvas ref={canvas} className="pdf-stage__overlay" width={width} height={height} aria-hidden="true" />;
}

/** 在 PDF 上填文字、日期與記號，不必列印再手寫。 */
export function PdfFill() {
  const editor = usePdfEditor();
  const { source, page, loading, saving, progress, status, error } = editor;
  const { items, shown, draft, setDraft, current: selected, commit, ...edits } = useEdits<Filled>();
  const [tool, setTool] = useState<Tool>('text');
  const [color, setColor] = useState<string>(COLORS[0].id);
  const [sizes, setSizes] = useState(SIZES);
  const [dateFormat, setDateFormat] = useState<DateFormat>('slash');
  /** 下一段文字的位置；沒有點過頁面時放在中間。 */
  const [textAt, setTextAt] = useState<Point | null>(null);
  const [zoom, setZoom] = useState(1);
  /** 看過的頁面有多大，單位是點。 */
  const [sheets, setSheets] = useState<Record<number, Size>>({});
  const textInput = useRef<HTMLTextAreaElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const focusNext = useRef<FocusOptions | null>(null);
  const today = useRef(new Date()).current;

  const busy = loading || saving;
  const locked = busy || draft !== null;
  const current = selected?.page === page ? selected : undefined;
  const sheet = sheets[page];
  /** 紙張很大時，同樣的字級也要跟著放大。 */
  const enlarge = sheet ? enlargeFor(sheet) : 1;
  const group = (current?.kind ?? tool) === 'text' || (!current && tool === 'date') ? 'text' : 'sign';
  const ring = (current?.kind ?? tool) === 'ring';
  const round = (value: number) => Math.round(value * 10) / 10;
  const size = !current ? sizes[group] : round((current.kind === 'text' ? current.size : current.box.height) / enlarge);
  const editsText = current ? current.kind === 'text' : tool === 'text';

  // 改過之後，先前「已下載」的說明不再適用。
  useEffect(() => editor.touch(), [items]);

  // 用 layout effect，上一次更新留下的 effect 才不會先把這次的要求用掉。
  useLayoutEffect(() => {
    const options = focusNext.current;
    if (!options || draft) return;
    focusNext.current = null;
    layer.current?.querySelector<HTMLElement>('.redact-box--on')?.focus(options);
  });

  function leaveText() {
    edits.select(null);
    setTextAt(null);
  }

  function add(item: Filled, options?: FocusOptions) {
    commit([...items, item], item.kind === 'text' ? `text${item.id}` : '');
    edits.select(item.id);
    setTextAt(null);
    if (options) focusNext.current = options;
  }

  /** `at` 是文字第一行左邊的中間。 */
  const textItem = (text: string, at: Point): Filled => ({
    id: edits.newId(), page, color, kind: 'text', text, size: sizes.text * enlarge, x: at.x, y: at.y - sizes.text * enlarge * 0.625,
  });

  function put(kind: Exclude<Tool, 'text'>, at: Point, options: FocusOptions) {
    if (kind === 'date') {
      add(textItem(writeDate(dateFormat, today), at), options);
      return;
    }
    const width = (kind === 'ring' ? RING.width : sizes.sign) * enlarge;
    const height = (kind === 'ring' ? RING.height : sizes.sign) * enlarge;
    const box = moveBox({ x: 0, y: 0, width, height }, at.x - width / 2, at.y - height / 2, sheet);
    add({ id: edits.newId(), page, color, kind, box }, options);
  }

  function press(event: MouseEvent<HTMLDivElement>, on: PageOnStage) {
    if (locked || !sheet || event.target !== event.currentTarget) return;
    const { x, y } = pointAt(event, event.currentTarget, on);
    const at = { x: x / on.scale, y: y / on.scale };
    if (tool !== 'text') {
      put(tool, at, { preventScroll: true });
      return;
    }
    edits.select(null);
    setTextAt(at);
    textInput.current?.focus({ preventScroll: window.matchMedia?.('(min-width: 961px)').matches });
  }

  function write(text: string) {
    if (current?.kind !== 'text') {
      if (text.trim() && sheet) add(textItem(text, textAt ?? { x: sheet.width / 2, y: sheet.height / 2 }));
    } else if (text.trim()) edits.replace({ ...current, text }, 'text');
    else {
      edits.remove(current.id);
      setTextAt({ x: current.x, y: current.y + current.size * 0.625 });
    }
  }

  function resize(points: number) {
    if (!ring) setSizes({ ...sizes, [group]: points });
    if (!current) return;
    if (current.kind === 'text') {
      edits.replace({ ...current, size: points * enlarge }, 'size');
      return;
    }
    const { box } = current;
    const scale = (points * enlarge) / box.height;
    const [width, height] = [Math.min(sheet.width, box.width * scale), Math.min(sheet.height, box.height * scale)];
    edits.replace({ ...current, box: moveBox({ ...box, width, height }, box.x + (box.width - width) / 2, box.y + (box.height - height) / 2, sheet) }, 'size');
  }

  function recolor(next: string) {
    setColor(next);
    if (current) edits.replace({ ...current, color: next }, 'color');
  }

  function download(from: PdfSource, deliver?: Deliver) {
    leaveText();
    void editor.download(from, { suffix: 'filled', failed: '無法填寫', done: `已下載，共填了 ${items.length} 處`, deliver }, async () => ({
      type: 'stamp', file: from.file, ...await toStamps(items, (index) => sheets[index]),
    }));
  }

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={locked} current={source ? `${source.file.name}（${source.preview.pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file, () => {
          edits.reset();
          setTextAt(null);
          setSheets({});
        })} />
      {source && (
        <section className="panel pdf-editor" aria-label="填寫文字" aria-busy={busy}>
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，填寫後簽章會失效。</p>}
          <div className="transform-toolbar" role="radiogroup" aria-label="要填的內容" onKeyDown={moveRadio}>
            {TOOLS.map(({ id, label }) => (
              <button key={id} type="button" role="radio" aria-checked={tool === id} tabIndex={tool === id ? 0 : -1} disabled={locked}
                className={`btn btn--compact ${tool === id ? 'btn--secondary btn--active' : 'btn--ghost'}`}
                onClick={() => {
                  setTool(id);
                  leaveText();
                }}>{label}</button>
            ))}
          </div>
          <p className="field__hint">{TOOLS.find(({ id }) => id === tool)!.hint}</p>
          <div className="transform-toolbar">
            <button type="button" className="btn btn--secondary" disabled={locked || !current} onClick={() => edits.remove(current!.id)}>刪除</button>
            <button type="button" className="btn btn--secondary" disabled={locked || !edits.canUndo} onClick={edits.undo}>復原</button>
            <button type="button" className="btn btn--secondary" disabled={locked || !edits.canRedo} onClick={edits.redo}>重做</button>
            <button type="button" className="btn btn--ghost" disabled={locked || !items.length} onClick={edits.clear}>清空</button>
          </div>
          {/* 設定放在頁面旁邊或下面，選取不同的內容時頁面才不會跳動。 */}
          <div className="annotate-columns">
            <PdfPageStage preview={source.preview} page={page} disabled={locked} zoom={zoom}
              onShow={(index, { width, height, scale }) => setSheets((before) => ({ ...before, [index]: { width: width / scale, height: height / scale } }))}
              onPage={(next) => {
                editor.setPage(next);
                leaveText();
              }}>
              {(on) => sheet && (
                <>
                  <FillOverlay items={shown.filter((item) => item.page === page)} on={on} sheet={sheet} />
                  <div ref={layer} className="pdf-fill-layer" data-tool={tool} onClick={(event) => press(event, on)}>
                    {shown.filter((item) => item.page === page).map((item, index) => (
                      <AdjustableBox key={item.id} className={`redact-box fill-box ${item === current ? 'redact-box--on' : ''}`}
                        label={`第 ${index + 1} 項：${item.kind === 'text' ? item.text : SIGN_NAMES[item.kind]}，可用方向鍵移動，按 Delete 刪除`}
                        box={scaleBox(layoutFilled(item, sheet).box, on.scale)} image={on} step={on.scale * enlarge}
                        handles={item === current && item.kind === 'ring' ? CORNERS : []} onSelect={() => {
                          edits.select(item.id);
                          setTextAt(null);
                        }}
                        onChange={(box) => setDraft(reshapeFilled(item, scaleBox(box, 1 / on.scale), sheet))}
                        onSettle={(box) => {
                          setDraft(null);
                          edits.replace(reshapeFilled(item, scaleBox(box, 1 / on.scale), sheet), 'box');
                        }}
                        onDelete={() => edits.remove(item.id)} />
                    ))}
                    {tool === 'text' && !current && textAt && (
                      <span className="annotate-caret" aria-hidden="true" style={{ left: `${(100 * textAt.x) / sheet.width}%`, top: `${(100 * textAt.y) / sheet.height}%` }} />
                    )}
                  </div>
                </>
              )}
            </PdfPageStage>
            <div className="annotate-settings">
              {current && <p className="field__hint">正在調整選取的{current.kind === 'text' ? '文字' : SIGN_NAMES[current.kind]}</p>}
              <div className="field-grid">
                {editsText && (
                  <label className="field annotate-text">
                    <span className="field__label">文字</span>
                    <textarea ref={textInput} className="field__input" rows={2} maxLength={FILL_MAX_TEXT} disabled={locked}
                      placeholder="輸入要填的文字，按 Enter 換行" value={current?.kind === 'text' ? current.text : ''}
                      onChange={(event) => write(event.currentTarget.value)} />
                  </label>
                )}
                {tool === 'date' && !current && (
                  <label className="field">
                    <span className="field__label">日期格式</span>
                    <select className="field__input" value={dateFormat} disabled={locked} onChange={(event) => setDateFormat(event.currentTarget.value as DateFormat)}>
                      {DATE_FORMATS.map(({ id }) => <option key={id} value={id}>{writeDate(id, today)}</option>)}
                    </select>
                  </label>
                )}
                {(!ring || current) && (
                  <NumberField id="pdf-fill-size" label={group === 'text' ? '文字大小（點）' : '記號大小（點）'} value={size} min={4} max={200} decimals={1} onChange={resize} />
                )}
                <div className="field">
                  <span className="field__label">顏色</span>
                  <div className="annotate-colors" role="radiogroup" aria-label="顏色" onKeyDown={moveRadio}>
                    {COLORS.map(({ id, label }) => {
                      const on = (current?.color ?? color) === id;
                      return (
                        <button key={id} type="button" role="radio" aria-checked={on} aria-label={label} title={label} disabled={locked}
                          tabIndex={on ? 0 : -1} className="annotate-color" style={{ '--swatch': id } as CSSProperties} onClick={() => recolor(id)} />
                      );
                    })}
                  </div>
                </div>
                {tool !== 'text' && (
                  <button type="button" className="btn btn--secondary" disabled={locked || !sheet}
                    onClick={() => put(tool, { x: sheet.width / 2, y: sheet.height / 2 }, {})}>加到頁面中間</button>
                )}
                <label className="field">
                  <span className="field__label">顯示比例</span>
                  <select className="field__input" value={zoom} disabled={locked} onChange={(event) => setZoom(Number(event.currentTarget.value))}>
                    <option value={1}>完整顯示</option>
                    <option value={1.5}>150%</option>
                    <option value={2}>200%</option>
                    <option value={3}>300%</option>
                  </select>
                </label>
              </div>
            </div>
          </div>
          {source.preview.hasForm && <p className="field__hint">這份 PDF 有可以直接輸入的欄位。填在欄位上時，那一欄會變成固定的內容，之後不能再改。</p>}
        </section>
      )}
      {source || busy ? (
        <ActionBar error={error} progress={progress} status={loading ? '正在讀取 PDF…' : saving ? '正在填入 PDF…'
          : status || (items.length ? `已填 ${items.length} 處` : '還沒有填任何內容')}>
          {saving && <button type="button" className="btn btn--secondary" onClick={editor.cancel}>取消</button>}
          {source && items.length > 0 && <ContinueButton disabled={locked} onUse={(deliver) => download(source, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={locked || !items.length} onClick={() => download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
