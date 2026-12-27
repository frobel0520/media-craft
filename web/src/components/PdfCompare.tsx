import { useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import type { Difference, PageMark } from '../lib/pdf-compare';
import type { CompareResult } from '../lib/pdf-compare-run';
import { countKinds, KINDS, listText, placeText, plainText, sheetsOf } from '../lib/pdf-difference-text';
import { PDF_COMPARE_MAX_BYTES, PDF_COMPARE_MAX_PAGES } from '../lib/pdf-limits';
import type { PdfPreview } from '../lib/pdf-preview';
import type { Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { PageTurner, PdfPageStage } from './PdfPageStage';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

type Side = 'old' | 'new';
type Slots = Record<Side, PdfSource | null>;
const NAMES: Record<Side, string> = { old: '舊的版本', new: '新的版本' };
const SIDES = ['old', 'new'] as const;
/** 清單太長會讓畫面變慢；下載與複製的不受影響。 */
const LISTED = 300;
const LONG = 160;
const clip = (text: string) => (text.length > LONG ? `${text.slice(0, LONG)}…` : text);

/** 找出兩個版本不一樣的地方，左右對照。 */
export function PdfCompare() {
  const saver = usePdfEditor();
  const [slots, setSlots] = useState<Slots>({ old: null, new: null });
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [result, setResult] = useState<CompareResult | null>(null);
  const [work, setWork] = useState<{ percent: number; stage: 'text' | 'look' } | null>(null);
  const [chosen, setChosen] = useState<Difference | null>(null);
  const [zoomed, setZoomed] = useState(true);
  const [onlyChanged, setOnlyChanged] = useState(true);
  const running = useRef<AbortController | null>(null);
  const opened = useRef(new Set<PdfPreview>());
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => () => {
    running.current?.abort();
    for (const preview of opened.current) preview.close();
  }, []);

  async function compare({ old, new: fresh }: Slots) {
    running.current?.abort();
    setResult(null);
    setChosen(null);
    setNote('');
    setWork(null);
    if (!old || !fresh) return;
    const { signal } = running.current = new AbortController();
    setWork({ percent: 0, stage: 'text' });
    try {
      const [{ comparePdfs }, { letterWidth }] = await Promise.all([import('../lib/pdf-compare-run'), import('../lib/pdf-preview')]);
      const done = await comparePdfs(old.preview, fresh.preview, {
        signal, measure: letterWidth,
        onProgress: (percent, stage) => { if (!signal.aborted) setWork({ percent, stage }); },
        onText: (found) => { if (!signal.aborted) setResult(found); },
      });
      if (!signal.aborted) setResult(done);
    } catch (failure) {
      if (!signal.aborted) setError(errorMessage(failure, '無法比較這兩份 PDF，檔案可能已損壞'));
    } finally {
      if (!signal.aborted) setWork(null);
    }
  }

  function change(next: Slots) {
    for (const side of SIDES) {
      const before = slots[side];
      if (!before || next.old === before || next.new === before) continue;
      before.preview.close();
      opened.current.delete(before.preview);
    }
    saver.touch();
    setSlots(next);
    void compare(next);
  }

  async function addFiles(files: File[]) {
    setError('');
    if (files.length > 2) return setError('一次比較兩份，請只選兩個檔案');
    setOpening(true);
    const added: PdfSource[] = [];
    try {
      const { openPdfPreview } = await import('../lib/pdf-preview');
      // 兩份一起選時，先修改的當作舊的版本。
      for (const file of [...files].sort((a, b) => a.lastModified - b.lastModified)) {
        const preview = await openPdfPreview(file);
        opened.current.add(preview);
        added.push({ file, preview });
        if (preview.pageCount > PDF_COMPARE_MAX_PAGES) throw new Error(`${file.name}：超過 ${PDF_COMPARE_MAX_PAGES} 頁，請先拆成幾份再比較`);
      }
      const [one, other] = added;
      if (other) change({ old: one!, new: other });
      else change(slots.old ? { ...slots, new: one! } : { ...slots, old: one! });
    } catch (failure) {
      for (const { preview } of added) {
        preview.close();
        opened.current.delete(preview);
      }
      setError(errorMessage(failure, '無法讀取 PDF，請重試'));
    } finally {
      setOpening(false);
    }
  }

  const differences = result?.differences ?? [];
  const index = Math.max(0, chosen ? differences.indexOf(chosen) : 0);
  const current = differences[index];
  const pair = result && current ? result.pairs[result.places[index]!] : undefined;
  const marks = useMemo(() => {
    const found: Record<Side, Map<number, Array<PageMark & { from: Difference }>>> = { old: new Map(), new: new Map() };
    for (const difference of result?.differences ?? []) {
      for (const side of SIDES) for (const mark of difference[side]) found[side].set(mark.page, [...(found[side].get(mark.page) ?? []), { ...mark, from: difference }]);
    }
    return found;
  }, [result]);
  const both = slots.old && slots.new;
  const busy = opening || saver.saving;
  const same = result && !work && !differences.length;

  function show(difference: Difference) {
    setChosen(difference);
    // 清單在頁面下方，頁面捲到看不見時帶回來。
    if (top.current!.getBoundingClientRect().bottom < 60) top.current!.scrollIntoView({ block: 'start' });
  }
  function stop() {
    running.current?.abort();
    setWork(null);
    setNote(result ? '已停止，圖片與線條沒有比完' : '已取消');
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(listText(differences));
      setNote(`已複製 ${differences.length.toLocaleString()} 處不同`);
    } catch {
      setNote('瀏覽器不允許複製，請改用下載');
    }
  }
  function download(deliver?: Deliver) {
    if (!both || !result) return;
    const sheets = sheetsOf(result, onlyChanged);
    setNote('');
    void saver.download(slots.new!, { suffix: 'compare', failed: '無法產生對照 PDF', done: `已下載對照 PDF，共 ${sheets.length} 頁`, deliver }, async () => {
      const [old, fresh, missing] = await Promise.all([
        textImage(`${NAMES.old}：${slots.old!.file.name}`, '#c5221f'), textImage(`${NAMES.new}：${slots.new!.file.name}`, '#137333'), textImage('這一份沒有對應的頁面', '#5f6368'),
      ]);
      return { type: 'compare', file: slots.old!.file, other: slots.new!.file, plan: { sheets, labels: { old, new: fresh, missing } } };
    });
  }

  const found = differences.length ? `${differences.length.toLocaleString()} 處不同：${countKinds(differences)}` : '';
  const status = opening ? '正在讀取 PDF…'
    : saver.saving ? '正在產生對照 PDF…'
      : work ? work.stage === 'text' ? '正在讀取文字…' : `正在比對圖片與線條…${found ? ` · 文字有 ${found}` : ''}`
        : note || saver.status || (same ? '沒有找到不同的地方' : found);

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" multiple
        limits={`選兩份來比較，每份最大 100 MB、${PDF_COMPARE_MAX_PAGES} 頁；不支援加密檔案`} maxBytes={PDF_COMPARE_MAX_BYTES} disabled={busy}
        current={both ? '再加入一份，會換掉新的版本' : slots.old || slots.new ? '還差一份，選好就會開始比較' : undefined} onFiles={(files) => void addFiles(files)} />
      {(slots.old || slots.new) && (
        <section className="panel compare-files" aria-label="要比較的兩份 PDF">
          <ul>
            {SIDES.map((side) => {
              const slot = slots[side];
              return (
                <li key={side} className={`compare-file compare-file--${side}`}>
                  <span className="field__label">{NAMES[side]}</span>
                  <span className="compare-file__name" title={slot?.file.name}>{slot ? `${slot.file.name}（${slot.preview.pageCount} 頁）` : '還沒選'}</span>
                  {slot && <button type="button" className="btn btn--ghost" disabled={busy} aria-label={`移除${NAMES[side]}`} onClick={() => change({ ...slots, [side]: null })}>移除</button>}
                </li>
              );
            })}
          </ul>
          {both && <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => change({ old: slots.new, new: slots.old })}>新舊對調</button>}
        </section>
      )}
      {result && (
        <section className="panel pdf-diff" aria-label="比較結果" aria-busy={work !== null}>
          {result.scanned && (
            <p className="alert alert--note">
              {result.scanned === 'both' ? '這兩份' : `「${slots[result.scanned]!.file.name}」`}沒有文字，可能是掃描的，所以只比畫面。重新掃描或列印過的頁面位置會差一點，可能整頁都標出來。
            </p>
          )}
          {same && <p className="alert alert--note">{result.scanned ? '兩份的畫面一樣，' : '兩份的文字、圖片與線條都一樣，'}沒有找到不同的地方。</p>}
          {current && (
            <>
              <div ref={top} className="pdf-diff__bar">
                <PageTurner page={index} count={differences.length} unit="處" onPage={(at) => setChosen(differences[at]!)} />
                <button type="button" className="btn btn--secondary" aria-pressed={zoomed} onClick={() => setZoomed(!zoomed)}>{zoomed ? '看整頁' : '放大'}</button>
              </div>
              <div className="pdf-diff__pages">
                {SIDES.map((side) => {
                  const page = current[side][0]?.page ?? pair?.[side] ?? null;
                  return (
                    <figure key={side} className={`pdf-diff__side pdf-diff__side--${side}`}>
                      <figcaption>{NAMES[side]}{page !== null && `，第 ${page + 1} 頁`}</figcaption>
                      {page === null ? <p className="pdf-stage__empty">這一份沒有對應的頁面</p>
                        : <ComparedPage source={slots[side]!} page={page} zoom={zoomed ? 2 : 1} marks={marks[side].get(page) ?? []} current={current} />}
                    </figure>
                  );
                })}
              </div>
              <ol className="pdf-diff__list" aria-label="不同的地方">
                {differences.slice(0, LISTED).map((difference, at) => (
                  <li key={at}>
                    <button type="button" className="pdf-diff__item" aria-current={at === index || undefined} onClick={() => show(difference)}>
                      <span className={`badge badge--${{ changed: 'warn', added: 'ok', removed: 'removed', moved: 'info', look: 'info' }[difference.kind]}`}>{KINDS[difference.kind]}</span>
                      <span className="pdf-diff__place">{placeText(difference)}</span>
                      <DifferenceText difference={difference} />
                    </button>
                  </li>
                ))}
              </ol>
              {differences.length > LISTED && <p className="field__hint">這裡只列前 {LISTED} 處，複製和下載的是全部。</p>}
              <label className="checkbox-row">
                <input type="checkbox" checked={onlyChanged} disabled={busy} onChange={(event) => { setOnlyChanged(event.currentTarget.checked); saver.touch(); }} />
                對照 PDF 只放有不同的頁面
              </label>
            </>
          )}
        </section>
      )}
      {slots.old || slots.new || opening ? (
        <ActionBar error={error || saver.error} progress={saver.progress ?? work?.percent ?? null} status={status}>
          {work && <button type="button" className="btn btn--secondary" onClick={stop}>{work.stage === 'look' ? '不比圖片了' : '取消'}</button>}
          {saver.saving && <button type="button" className="btn btn--secondary" onClick={saver.cancel}>取消</button>}
          {both && !work && !result && !opening && <button type="button" className="btn btn--secondary" onClick={() => void compare(slots)}>重新比較</button>}
          <button type="button" className="btn btn--secondary" disabled={!differences.length} onClick={() => void copy()}>複製清單</button>
          <ContinueButton disabled={!differences.length || busy || work !== null} onUse={download} />
          <button type="button" className="btn btn--primary" disabled={!differences.length || busy || work !== null} onClick={() => download()}>下載對照 PDF</button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}

function DifferenceText({ difference }: { difference: Difference }) {
  const { kind, before, after, lead, tail } = difference;
  const plain = plainText(difference);
  if (plain) return <span className="pdf-diff__text">{plain}</span>;
  return (
    <span className="pdf-diff__text">
      {lead && `…${lead}`}
      {before && kind !== 'moved' && <del>{clip(before)}</del>}
      {after && <ins>{clip(after)}</ins>}
      {kind === 'moved' ? '（文字一樣，換了地方）' : tail && `${tail}…`}
    </span>
  );
}

/** 一頁與上面的標記；換到另一處時，捲到看得到的地方。 */
function ComparedPage({ source, page, zoom, marks, current }: {
  source: PdfSource; page: number; zoom: number; marks: ReadonlyArray<PageMark & { from: Difference }>; current: Difference;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<object | null>(null);

  useEffect(() => {
    const mark = marks.find(({ from }) => from === current);
    const [outer, inner] = [frame.current, stage.current];
    if (!outer || !inner || !mark || zoom === 1) return;
    const svg = inner.querySelector('svg')!;
    const { width, height } = svg.viewBox.baseVal;
    const { box } = mark;
    outer.scrollTop = ((box.y + Math.min(box.height, outer.clientHeight / 2) / 2) / height) * inner.offsetHeight - outer.clientHeight / 2;
    outer.scrollLeft = ((box.x + box.width / 2) / width) * inner.offsetWidth - outer.clientWidth / 2;
  }, [current, marks, zoom, shown]);

  return (
    <PdfPageStage preview={source.preview} page={page} zoom={zoom} frame={frame} stage={stage} onShow={(_, size) => setShown(size)}>
      {({ width, height, scale }) => (
        <svg className="pdf-stage__overlay" viewBox={`0 0 ${width / scale} ${height / scale}`} preserveAspectRatio="none" aria-hidden="true">
          {marks.map(({ box, caret, from }, at) => (
            <rect key={at} {...box} rx={caret ? 0 : 1.5} className={`pdf-diff__mark ${caret ? 'pdf-diff__mark--caret' : ''} ${from === current ? 'pdf-diff__mark--current' : ''}`} />
          ))}
        </svg>
      )}
    </PdfPageStage>
  );
}

/** 對照 PDF 上的說明文字；PDF 的標準字型沒有中文，所以畫成圖片。 */
async function textImage(text: string, color: string): Promise<ArrayBuffer> {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d')!;
  const font = '600 40px system-ui, "Noto Sans TC", sans-serif';
  context.font = font;
  canvas.width = Math.min(4096, Math.ceil(context.measureText(text).width) + 4);
  canvas.height = 52;
  context.font = font;
  context.fillStyle = color;
  context.textBaseline = 'middle';
  context.fillText(text, 2, 27, canvas.width - 4);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Cannot draw the label');
  return blob.arrayBuffer();
}
