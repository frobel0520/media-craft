import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Size } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { FOLD_EDGE, FOLD_LOOK, foldablePages, readFold, usualFold, type FoldWay } from '../lib/pdf-fold';
import { PDF_STAMP_MAX_BYTES } from '../lib/pdf-limits';
import type { PdfPreview } from '../lib/pdf-preview';
import { parsePdfPages } from '../lib/pdf-range';
import type { Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { PdfPageStage } from './PdfPageStage';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

const WAYS: ReadonlyArray<{ id: FoldWay; label: string; sides: [string, string] }> = [
  { id: 'across', label: '左右兩頁', sides: ['左邊，橫書', '右邊，直書'] }, { id: 'down', label: '上下兩頁', sides: ['上面', '下面'] },
];
const within = (at: number) => Math.min(1 - FOLD_EDGE, Math.max(FOLD_EDGE, at));

interface Looked { preview: PdfPreview; way: FoldWay; sizes: Size[]; folds: Array<number | null> }

/** 把一頁裡的兩頁分開，例如攤開掃描的書。 */
export function PdfHalve() {
  const editor = usePdfEditor();
  const { source, page, loading, saving, status, error, touch } = editor;
  const preview = source?.preview;
  const pageCount = preview?.pageCount ?? 0;
  const [way, setWay] = useState<FoldWay>('across');
  const [first, setFirst] = useState<'start' | 'end'>('start');
  const [together, setTogether] = useState(false);
  const [range, setRange] = useState('');
  const [looked, setLooked] = useState<Looked | null>(null);
  const [looks, setLooks] = useState(0);
  /** 自己移過的位置；全部一樣時記在 -1。 */
  const [moved, setMoved] = useState<ReadonlyMap<number, number>>(new Map());
  const stage = useRef<HTMLDivElement>(null);
  const ready = looked && looked.preview === preview && looked.way === way ? looked : null;
  const looking = preview !== undefined && !ready;
  const busy = loading || saving || looking;

  // 每一頁先找一次中縫。
  useEffect(() => {
    if (!preview || !looking) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const [sizes, folds]: [Size[], Array<number | null>] = [[], []];
      for (let index = 0; index < preview.pageCount && !signal.aborted; index++) {
        setLooks(index);
        sizes.push(await preview.size(index).catch(() => ({ width: 1, height: 1 })));
        try {
          folds.push(await readFold((await preview.image(index, FOLD_LOOK, signal)).blob, way));
        } catch {
          // 畫不出來的頁面照其他頁切。
          folds.push(null);
        }
      }
      if (!signal.aborted) setLooked({ preview, way, sizes, folds });
    })();
    return () => controller.abort();
  }, [preview, looking, way]);

  let chosen: number[] = [];
  let problem = '';
  try {
    if (ready) chosen = range.trim() ? parsePdfPages(range, pageCount, Infinity) : foldablePages(ready.sizes, way);
  } catch (failure) {
    problem = errorMessage(failure, '頁碼格式不正確');
  }
  const wanted = new Set(chosen);
  const usual = ready ? usualFold(ready.folds.filter((_, index) => wanted.has(index))) : 0.5;
  const cuts = Array.from({ length: pageCount }, (_, index) => {
    if (!wanted.has(index)) return null;
    return within(together ? moved.get(-1) ?? usual : moved.get(index) ?? ready?.folds[index] ?? usual);
  });
  const cut = cuts[page] ?? null;
  /** 這一頁拆開以後是第幾頁。 */
  const start = page + 1 + cuts.slice(0, page).filter((at) => at !== null).length;
  const { sides } = WAYS.find(({ id }) => id === way)!;

  function move(at: number) {
    setMoved(new Map(moved).set(together ? -1 : page, within(at)));
    touch();
  }
  function drag(event: PointerEvent<HTMLElement>) {
    if (event.type === 'pointerdown') event.currentTarget.setPointerCapture(event.pointerId);
    else if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const { left, top, width, height } = stage.current!.getBoundingClientRect();
    move(way === 'across' ? (event.clientX - left) / width : (event.clientY - top) / height);
  }
  function press(event: KeyboardEvent) {
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
    if (!step || cut === null) return;
    event.preventDefault();
    move(cut + step * (event.shiftKey ? 0.02 : 0.002));
  }

  function download(from: PdfSource, deliver?: Deliver) {
    void editor.download(from, { suffix: 'halves', failed: '無法拆開這份 PDF', done: `已下載，共 ${pageCount + chosen.length} 頁`, deliver },
      () => ({ type: 'halve', file: from.file, plan: { way, first, cuts } }));
  }

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={loading || saving} current={source ? `${source.file.name}（${pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file, () => {
          setRange('');
          setMoved(new Map());
        })} />
      {source && (
        <section className="panel pdf-editor pdf-marks" aria-label="一頁拆成兩頁" aria-busy={busy}>
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，修改後簽章會失效。</p>}
          <div className="pdf-marks__settings">
            <div className="field-grid">
              <label className="field">
                <span className="field__label">一頁裡面是</span>
                <select className="field__input" value={way} disabled={busy} onChange={(event) => {
                  setWay(event.currentTarget.value as FoldWay);
                  setMoved(new Map());
                  touch();
                }}>
                  {WAYS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">先放哪一邊</span>
                <select className="field__input" value={first} disabled={busy} onChange={(event) => {
                  setFirst(event.currentTarget.value as typeof first);
                  touch();
                }}>
                  <option value="start">{sides[0]}</option>
                  <option value="end">{sides[1]}</option>
                </select>
              </label>
              {pageCount > 1 && (
                <label className="field">
                  <span className="field__label">切開的位置</span>
                  <select className="field__input" value={together ? 'all' : 'each'} disabled={busy} onChange={(event) => {
                    setTogether(event.currentTarget.value === 'all');
                    touch();
                  }}>
                    <option value="each">每一頁各自</option>
                    <option value="all">全部頁面一樣</option>
                  </select>
                </label>
              )}
              {pageCount > 1 && (
                <label className="field">
                  <span className="field__label">要拆哪幾頁</span>
                  <input className="field__input" value={range} disabled={busy} maxLength={4096} aria-invalid={Boolean(problem)}
                    placeholder="例如 2-9"
                    onChange={(event) => {
                      setRange(event.currentTarget.value);
                      touch();
                    }} />
                </label>
              )}
            </div>
            <p className="field__hint">內容不重新壓縮，畫質不變。
              {cut === null ? ready && !problem ? '這一頁不拆，維持原樣。' : '' : '拖曳頁面上的線，可以改切開的位置。'}
              {pageCount > 1 && !range.trim() && chosen.length < pageCount && `沒有填頁碼時，只拆${way === 'across' ? '橫' : '直'}的頁面。`}
            </p>
            <p className="field__hint">分開的兩頁共用同一份內容，只刪掉一頁不會真的移除。要移除個資請用「塗黑個資」。</p>
          </div>
          <PdfPageStage preview={source.preview} page={page} disabled={saving} stage={stage} onPage={editor.setPage}>
            {() => ready && cut !== null && (
              <div className={`halve halve--${way}`}>
                {[0, 1].map((side) => (
                  <span key={side} className="compare-pill halve__page" style={{ [way === 'across' ? 'left' : 'top']: `${(side ? (cut + 1) / 2 : cut / 2) * 100}%` }}>
                    第 {start + (side === (first === 'start' ? 0 : 1) ? 0 : 1)} 頁
                  </span>
                ))}
                <div className="halve__line" role="slider" tabIndex={0} aria-label="切開的位置" aria-orientation={way === 'across' ? 'horizontal' : 'vertical'}
                  aria-valuemin={FOLD_EDGE * 100} aria-valuemax={100 - FOLD_EDGE * 100} aria-valuenow={Math.round(cut * 1000) / 10} aria-disabled={busy}
                  style={{ [way === 'across' ? 'left' : 'top']: `${cut * 100}%` }}
                  onPointerDown={busy ? undefined : drag} onPointerMove={busy ? undefined : drag} onKeyDown={busy ? undefined : press} />
              </div>
            )}
          </PdfPageStage>
        </section>
      )}
      {source || loading ? (
        <ActionBar error={error} progress={looking ? Math.round((100 * looks) / pageCount) : editor.progress}
          status={loading ? '正在讀取 PDF…' : saving ? '正在拆開頁面…' : looking ? `正在找中縫…第 ${looks + 1}／${pageCount} 頁`
            : status || problem || `${pageCount} 頁會變成 ${pageCount + chosen.length} 頁`}>
          {saving && <button type="button" className="btn btn--secondary" onClick={editor.cancel}>取消</button>}
          {source && chosen.length > 0 && <ContinueButton disabled={busy} onUse={(deliver) => download(source, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={busy || !chosen.length} onClick={() => download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
