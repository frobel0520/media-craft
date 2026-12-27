import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { minHeight, minWidth, moveBox, type Box, type Size } from '../lib/crop-box';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { blackOut, REDACT_DPI } from '../lib/pdf-black-out';
import { PDF_STAMP_MAX_BYTES } from '../lib/pdf-limits';
import { boxBetween } from '../lib/redact';
import type { Point } from '../lib/retouch';
import type { Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { AdjustableBox, CORNERS } from './AdjustableBox';
import { FilePicker } from './FilePicker';
import { PdfPageStage } from './PdfPageStage';
import { useEdits } from './useEdits';
import { pointAt } from './usePhoto';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

/** 塗黑的一處。位置是占頁面的比例，左上角為原點。 */
interface Covered { id: number; page: number; box: Box }

/** 在畫面上拖曳不到這個距離，視為點一下。 */
const MIN_DRAG = 5;

const scaleBox = ({ x, y, width, height }: Box, across: number, down: number): Box => ({ x: x * across, y: y * down, width: width * across, height: height * down });
const toPixels = (box: Box, size: Size) => scaleBox(box, size.width, size.height);
const toShare = (box: Box, size: Size) => scaleBox(box, 1 / size.width, 1 / size.height);

/**
 * 塗黑 PDF 裡的個資；頁面換成圖片，底下的內容不會留在檔案裡。
 * 預設整份都換：各頁常共用字型，字型會依序記下用過的字，只換塗過的頁面，姓名這類短詞仍可能被讀出來。
 */
export function PdfRedact() {
  const editor = usePdfEditor();
  const { source, page, loading, saving, progress, status, error } = editor;
  const { items, shown, draft, setDraft, current, commit, ...edits } = useEdits<Covered>();
  const drawing = useRef<{ pointer: number; clientX: number; clientY: number; start: Point; box: Box } | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  const focusNext = useRef<FocusOptions | null>(null);
  /** 沒塗到的頁面保留原樣，不換成圖片。 */
  const [keepOthers, setKeepOthers] = useState(false);
  /** 正在做的那一頁，讓使用者知道進度。 */
  const [making, setMaking] = useState('');

  const busy = loading || saving;
  const locked = busy || draft !== null;
  const pageCount = source?.preview.pageCount ?? 0;
  const covered = new Set(items.map((item) => item.page));
  /** 要換成圖片的頁面。 */
  const pages = Array.from({ length: pageCount }, (_, index) => index).filter((index) => !keepOthers || covered.has(index));
  const chosen = current?.page === page ? current : undefined;

  // 改過之後，先前「已下載」的說明不再適用。
  useEffect(() => editor.touch(), [items]);

  useEffect(() => {
    const options = focusNext.current;
    if (!options || draft) return;
    focusNext.current = null;
    layer.current?.querySelector<HTMLElement>('.redact-box--on')?.focus(options);
  });

  function add(box: Box, options: FocusOptions) {
    const item = { id: edits.newId(), page, box };
    commit([...items, item]);
    edits.select(item.id);
    focusNext.current = options;
  }

  function begin(event: PointerEvent<HTMLDivElement>, size: Size) {
    if (locked || drawing.current || event.button !== 0 || event.target !== event.currentTarget) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const start = pointAt(event, event.currentTarget, size);
    drawing.current = { pointer: event.pointerId, clientX: event.clientX, clientY: event.clientY, start, box: { ...start, width: 0, height: 0 } };
    edits.select(null);
  }

  function follow(event: PointerEvent<HTMLDivElement>, size: Size) {
    const active = drawing.current;
    if (active?.pointer !== event.pointerId) return;
    active.box = boxBetween(active.start, pointAt(event, event.currentTarget, size));
    setDraft({ id: 0, page, box: toShare(active.box, size) });
  }

  function finish(event: PointerEvent<HTMLDivElement>, size: Size) {
    const active = drawing.current;
    if (active?.pointer !== event.pointerId) return;
    drawing.current = null;
    setDraft(null);
    // 沒有拉開就放開：只是取消選取，不留下看不見的小框。
    if (Math.hypot(event.clientX - active.clientX, event.clientY - active.clientY) < MIN_DRAG) return;
    const { x, y, width, height } = active.box;
    const box = moveBox({ x, y, width: Math.max(width, minWidth(size, null)), height: Math.max(height, minHeight(size, null)) }, x, y, size);
    add(toShare(box, size), { preventScroll: true });
  }

  function coverEveryPage({ box }: Covered) {
    const others = Array.from({ length: pageCount }, (_, index) => index).filter((index) => !items.some((item) => (
      item.page === index && item.box.x === box.x && item.box.y === box.y && item.box.width === box.width && item.box.height === box.height
    )));
    commit([...items, ...others.map((index) => ({ id: edits.newId(), page: index, box }))]);
  }

  function download({ file, preview }: PdfSource, deliver?: Deliver) {
    edits.select(null);
    void editor.download({ file, preview }, {
      suffix: 'redacted', failed: '無法塗黑', done: `已下載，${pages.length} 頁已換成圖片`, deliver,
    }, async (report, signal) => {
      const redacted = [];
      for (const [index, each] of pages.entries()) {
        setMaking(`正在處理第 ${index + 1}／${pages.length} 頁…`);
        report((100 * index) / pages.length);
        const { blob } = await preview.image(each, { type: 'image/png', dpi: REDACT_DPI, quality: 1 }, signal);
        redacted.push({ page: each, image: await blackOut(blob, items.filter((item) => item.page === each).map(({ box }) => box)) });
        signal.throwIfAborted();
      }
      setMaking('正在存成 PDF…');
      report(100);
      return { type: 'redact', file, pages: redacted };
    });
  }

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={locked} current={source ? `${source.file.name}（${source.preview.pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file, edits.reset)} />
      {source && (
        <section className="panel pdf-editor" aria-label="塗黑個資" aria-busy={busy}>
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，塗黑後簽章會失效。</p>}
          <p className="field__hint">在頁面上拖曳，蓋住要塗黑的地方。頁面會變成圖片，底下的內容真的移除；之後不能選取文字，連結也不能點。</p>
          <div className="transform-toolbar">
            <button type="button" className="btn btn--secondary" disabled={locked} onClick={() => add({ x: 0.35, y: 0.45, width: 0.3, height: 0.04 }, {})}>加入方框</button>
            <button type="button" className="btn btn--secondary" disabled={locked || !chosen} onClick={() => edits.remove(chosen!.id)}>刪除方框</button>
            {pageCount > 1 && (
              <button type="button" className="btn btn--secondary" disabled={locked || !chosen} onClick={() => coverEveryPage(chosen!)}>每頁同一位置都塗</button>
            )}
            <button type="button" className="btn btn--secondary" disabled={locked || !edits.canUndo} onClick={edits.undo}>復原</button>
            <button type="button" className="btn btn--secondary" disabled={locked || !edits.canRedo} onClick={edits.redo}>重做</button>
            <button type="button" className="btn btn--ghost" disabled={locked || !items.length} onClick={edits.clear}>清空</button>
          </div>
          <PdfPageStage preview={source.preview} page={page} disabled={locked} onPage={(next) => {
            editor.setPage(next);
            edits.select(null);
          }}>
            {(size) => (
              <div ref={layer} className="pdf-redact-layer" onPointerDown={(event) => begin(event, size)} onPointerMove={(event) => follow(event, size)}
                onPointerUp={(event) => finish(event, size)} onPointerCancel={(event) => finish(event, size)}>
                {shown.filter((item) => item.page === page).map((item, index) => (
                  <AdjustableBox key={item.id} className={`redact-box pdf-redact-box ${item === current ? 'redact-box--on' : ''}`}
                    label={`第 ${index + 1} 處，可用方向鍵移動，按 Delete 刪除`} box={toPixels(item.box, size)} image={size}
                    handles={item === current ? CORNERS : []} onSelect={() => edits.select(item.id)}
                    onChange={(box) => setDraft({ ...item, box: toShare(box, size) })}
                    onSettle={(box) => {
                      setDraft(null);
                      edits.replace({ ...item, box: toShare(box, size) }, 'box');
                    }}
                    onDelete={() => edits.remove(item.id)} />
                ))}
              </div>
            )}
          </PdfPageStage>
          {pageCount > 1 && (
            <div>
              <label className="checkbox-row">
                <input type="checkbox" checked={keepOthers} disabled={locked} aria-describedby="pdf-redact-keep" onChange={(event) => {
                  setKeepOthers(event.currentTarget.checked);
                  editor.touch();
                }} />
                沒塗到的頁面保留文字
              </label>
              <p className="field__hint" id="pdf-redact-keep">
                檔案較小，也能選取文字。但各頁共用的字型會記下用過哪些字，懂技術的人可能推出被塗掉的姓名或號碼；要最保險就不要勾選。
              </p>
            </div>
          )}
          <p className="field__hint">書籤、附件、標題與作者等文件資訊也會一起移除，避免留下個資。下載後請再看過一次，確認要遮的都遮到了。</p>
        </section>
      )}
      {source || busy ? (
        <ActionBar error={error} progress={progress} status={loading ? '正在讀取 PDF…' : saving ? making
          : status || (items.length ? `已塗 ${items.length} 處，${pages.length} 頁會變成圖片` : '還沒有塗任何地方，請在頁面上拖曳')}>
          {saving && <button type="button" className="btn btn--secondary" onClick={editor.cancel}>取消</button>}
          {source && items.length > 0 && <ContinueButton disabled={locked} onUse={(deliver) => download(source, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={locked || !items.length} onClick={() => download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
