import { useEffect, useState } from 'react';
import type { Size } from '../lib/crop-box';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { PDF_STAMP_MAX_BYTES } from '../lib/pdf-limits';
import { planPaper, type PaperOptions } from '../lib/pdf-paper';
import type { PdfPreview } from '../lib/pdf-preview';
import type { SheetPlan } from '../lib/pdf-sheets';
import { POINTS_PER_MM } from '../lib/pdf-trim';
import type { Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { PageTurner } from './PdfPageStage';
import { SheetView } from './PdfSheets';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

const PAPER_LABELS: ReadonlyArray<{ id: PaperOptions['paper']; label: string }> = [
  { id: 'a4', label: 'A4' }, { id: 'a3', label: 'A3' }, { id: 'a5', label: 'A5' }, { id: 'b4', label: 'B4' }, { id: 'b5', label: 'B5' },
  { id: 'letter', label: 'Letter' }, { id: 'first', label: '和第一頁一樣大' },
];
const TURNS: ReadonlyArray<{ id: PaperOptions['turn']; label: string }> = [
  { id: 'each', label: '跟著每一頁' }, { id: 'portrait', label: '全部直式' }, { id: 'landscape', label: '全部橫式' },
];
/** 公釐。 */
const MARGINS = [0, 5, 10, 20];
const inMm = (points: number) => Math.round(points / POINTS_PER_MM);

/** 把大小不一的頁面都放到同一種紙上。 */
export function PdfPaper() {
  const editor = usePdfEditor();
  const { source, page, loading, saving, status, error, touch } = editor;
  const [options, setOptions] = useState<PaperOptions>({ paper: 'a4', turn: 'each', enlarge: true, margin: 0 });
  /** 每一頁有多大；還沒讀完時是 null。 */
  const [read, setRead] = useState<{ preview: PdfPreview; sizes: Size[] } | null>(null);
  const preview = source?.preview;
  const pageCount = preview?.pageCount ?? 0;
  const sizes = read && read.preview === preview ? read.sizes : null;
  const busy = loading || saving;

  useEffect(() => {
    if (!preview) return;
    let wanted = true;
    void (async () => {
      try {
        const found: Size[] = [];
        for (let index = 0; index < preview.pageCount && wanted; index++) found.push(await preview.size(index));
        if (wanted) setRead({ preview, sizes: found });
      } catch {
        if (wanted) editor.setError('無法讀取頁面大小，檔案可能已損壞');
      }
    })();
    return () => { wanted = false; };
  }, [preview]);

  function change(patch: Partial<PaperOptions>) {
    setOptions({ ...options, ...patch });
    touch();
  }

  const plans = sizes?.map((size) => planPaper(size, sizes[0], options)) ?? [];
  const changed = plans.filter(Boolean).length;
  const label = PAPER_LABELS.find(({ id }) => id === options.paper)!.label;
  const size = sizes?.[page];
  const plan = plans[page];
  const shown: SheetPlan | null = size
    ? { sheet: plan?.sheet ?? size, cells: [plan?.box ?? { x: 0, y: 0, ...size }], sheets: [[page]], border: false } : null;

  function download(from: PdfSource, deliver?: Deliver) {
    void editor.download(from, { suffix: options.paper === 'first' ? 'same-size' : options.paper, failed: '無法改這份 PDF 的紙張大小', done: `已下載，改了 ${changed} 頁`, deliver },
      () => ({ type: 'paper', file: from.file, options }));
  }

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file)} />
      {source && (
        <section className="panel pdf-editor pdf-marks" aria-label="統一紙張大小" aria-busy={busy}>
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，修改後簽章會失效。</p>}
          <div className="pdf-marks__settings">
            <div className="field-grid">
              <label className="field">
                <span className="field__label">紙張</span>
                <select className="field__input" value={options.paper} disabled={busy}
                  onChange={(event) => change({ paper: event.currentTarget.value as PaperOptions['paper'] })}>
                  {PAPER_LABELS.map(({ id, label: text }) => <option key={id} value={id}>{text}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">紙張方向</span>
                <select className="field__input" value={options.turn} disabled={busy}
                  onChange={(event) => change({ turn: event.currentTarget.value as PaperOptions['turn'] })}>
                  {TURNS.map(({ id, label: text }) => <option key={id} value={id}>{text}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">四周留白</span>
                <select className="field__input" value={Math.round(options.margin / POINTS_PER_MM)} disabled={busy}
                  onChange={(event) => change({ margin: Number(event.currentTarget.value) * POINTS_PER_MM })}>
                  {MARGINS.map((mm) => <option key={mm} value={mm}>{mm ? `${mm} 公釐` : '不留'}</option>)}
                </select>
              </label>
            </div>
            <label className="checkbox-row">
              <input type="checkbox" checked={options.enlarge} disabled={busy} onChange={(event) => change({ enlarge: event.currentTarget.checked })} />
              比紙小的頁面也放大
            </label>
            <p className="field__hint">內容等比例縮放，不會變形或被切掉；文字、連結、書籤與表單都保留。</p>
          </div>
          <div className="pdf-stage">
            <PageTurner page={page} count={pageCount} unit="頁" disabled={busy} onPage={editor.setPage} />
            {shown && <SheetView preview={source.preview} plan={shown} at={0} first={size!} />}
            {size && <p className="field__hint" role="status">
              原本 {inMm(size.width)} × {inMm(size.height)} 公釐{plan ? `，改成 ${inMm(plan.sheet.width)} × ${inMm(plan.sheet.height)} 公釐` : '，不用改'}
            </p>}
          </div>
        </section>
      )}
      {source || loading ? (
        <ActionBar error={error} progress={editor.progress}
          status={loading ? '正在讀取 PDF…' : saving ? '正在調整頁面…' : status || (!sizes ? '正在讀取頁面大小…'
            : changed ? `${pageCount} 頁中有 ${changed} 頁會改成${options.paper === 'first' ? '' : ' '}${label}` : '每一頁都已經是這個大小')}>
          {saving && <button type="button" className="btn btn--secondary" onClick={editor.cancel}>取消</button>}
          {source && changed > 0 && <ContinueButton disabled={busy} onUse={(deliver) => download(source, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={busy || !changed} onClick={() => download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
