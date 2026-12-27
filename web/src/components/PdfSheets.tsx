import { useEffect, useState } from 'react';
import type { Size } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { PDF_STAMP_MAX_BYTES } from '../lib/pdf-limits';
import type { PdfPreview } from '../lib/pdf-preview';
import { parsePdfPages } from '../lib/pdf-range';
import { fitInside, PER_SHEET, planSheets, type SheetOptions, type SheetPlan, type SheetWay } from '../lib/pdf-sheets';
import type { Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { PageTurner } from './PdfPageStage';
import { useEntry, usePresets } from './ToolPane';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

const DEFAULTS: SheetOptions = { way: 'flow', perSheet: 2, paper: 'a4', turn: 'auto', order: 'across', gap: 'small', border: false };
const WAYS: Array<{ id: SheetWay; label: string }> = [
  { id: 'flow', label: '依序排列' }, { id: 'repeat', label: '同一頁重複放滿' }, { id: 'booklet', label: '小冊子' },
];
/** 一般影印紙疊起來，大約這麼多張還折得整齊。 */
const FOLDABLE = 15;
/** 預覽的解析度分級，稍微改間距時不必重畫。 */
const DPI_STEP = 12;

type Drawn = { url: string; size: Size };

/** 畫出一張紙上用到的頁面；同一頁只畫一次。 */
function useDrawnPages(preview: PdfPreview, pages: readonly number[], dpi: number) {
  const key = `${pages.join()}@${dpi}`;
  const [drawn, setDrawn] = useState<{ key: string; preview: PdfPreview; pages: ReadonlyMap<number, Drawn | null> } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const urls: string[] = [];
    const ready = new Map<number, Drawn | null>();
    for (const page of pages) {
      Promise.all([preview.size(page), preview.image(page, { type: 'image/png', dpi, quality: 1 }, controller.signal)])
        .then(([size, { blob }]) => {
          if (controller.signal.aborted) return;
          const url = URL.createObjectURL(blob);
          urls.push(url);
          ready.set(page, { url, size });
        }, () => ready.set(page, null))
        .finally(() => { if (!controller.signal.aborted) setDrawn({ key, preview, pages: new Map(ready) }); });
    }
    return () => {
      controller.abort();
      urls.forEach(URL.revokeObjectURL);
    };
  }, [preview, key]);
  return drawn?.key === key && drawn.preview === preview ? drawn.pages : new Map<number, Drawn | null>();
}

/** 一張紙排好的樣子，位置和輸出用同一份計算。 */
export function SheetView({ preview, plan: { sheet, cells, sheets, border }, at, first }: { preview: PdfPreview; plan: SheetPlan; at: number; first: Size }) {
  const slots = sheets[at];
  const used = [...new Set(slots)].filter((page): page is number => page !== null);
  const scale = fitInside(cells[0], first).width / first.width;
  const drawn = useDrawnPages(preview, used, Math.max(DPI_STEP, Math.ceil((144 * scale) / DPI_STEP) * DPI_STEP));
  return (
    <div className="pdf-stage__frame pdf-stage__frame--sheet">
      <div className="pdf-stage__page pdf-sheet" role="group" aria-label={`第 ${at + 1} 張`} style={{ aspectRatio: sheet.width / sheet.height, width: sheet.width > sheet.height ? 720 : 510 }}>
        {slots.map((page, index) => {
          if (page === null) return null;
          const shown = drawn.get(page);
          const box = shown ? fitInside(cells[index], shown.size) : cells[index];
          return (
            <span key={index} className={`pdf-sheet__cell ${border && shown ? 'pdf-sheet__cell--border' : ''}`} style={{
              left: `${(box.x / sheet.width) * 100}%`, top: `${(box.y / sheet.height) * 100}%`,
              width: `${(box.width / sheet.width) * 100}%`, height: `${(box.height / sheet.height) * 100}%`,
            }}>
              {shown ? <img src={shown.url} alt={`第 ${page + 1} 頁`} draggable={false} /> : <span role="status">{shown === null ? '無法顯示' : `第 ${page + 1} 頁`}</span>}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** 把好幾頁排在同一張紙上，或排成對折的小冊子。 */
export function PdfSheets() {
  const editor = usePdfEditor();
  const { source, page: at, loading, saving, status, error, touch } = editor;
  const [options, setOptions] = useState(DEFAULTS);
  const [range, setRange] = useState('');
  /** 選到的第一頁有多大，用來挑直橫與排法。 */
  const [first, setFirst] = useState<{ preview: PdfPreview; page: number; size: Size } | null>(null);
  const busy = loading || saving;
  const booklet = options.way === 'booklet';

  useEntry(busy, usePresets({ flow: () => change({ way: 'flow' }), booklet: (on) => change({ way: on ? 'booklet' : 'flow' }) }, source !== null));

  const preview = source?.preview;
  const pageCount = preview?.pageCount ?? 0;

  let pages: number[] = [];
  let problem = '';
  let plan: SheetPlan | null = null;
  try {
    if (source) pages = parsePdfPages(range, pageCount, Infinity);
  } catch (failure) {
    problem = errorMessage(failure, '頁碼格式不正確');
  }
  const [lead] = pages;
  const known = first && first.preview === preview && first.page === lead ? first.size : null;
  try {
    if (known) plan = planSheets(pages, known, options);
  } catch (failure) {
    problem = errorMessage(failure, '無法排列，請換一種設定');
  }

  useEffect(() => {
    if (!preview || lead === undefined) return;
    let wanted = true;
    void preview.size(lead).then((size) => { if (wanted) setFirst({ preview, page: lead, size }); }, () => {
      if (wanted) editor.setError(`無法讀取第 ${lead + 1} 頁`);
    });
    return () => { wanted = false; };
  }, [preview, lead]);

  function change(patch: Partial<SheetOptions>) {
    setOptions({ ...options, ...patch });
    editor.setPage(0);
    touch();
  }

  const sheetCount = plan?.sheets.length ?? 0;
  const shown = Math.min(at, sheetCount - 1);
  const unit = booklet ? '面' : '張';
  const blank = booklet && plan ? sheetCount * 2 - pages.length : 0;
  const size = booklet ? `${sheetCount / 2} 張紙，雙面共 ${sheetCount} 面` : `${sheetCount} 張`;

  function download(from: PdfSource, made: SheetPlan, deliver?: Deliver) {
    void editor.download(from, {
      suffix: booklet ? 'booklet' : `${options.perSheet}in1`, failed: '無法排列這份 PDF', done: `已下載，共 ${size}`, deliver,
    }, () => ({ type: 'sheets', file: from.file, plan: made }));
  }

  const select = <K extends 'way' | 'perSheet' | 'paper' | 'turn' | 'order' | 'gap'>(label: string, key: K, choices: ReadonlyArray<{ id: SheetOptions[K]; label: string }>) => (
    <label className="field">
      <span className="field__label">{label}</span>
      <select className="field__input" value={options[key]} disabled={busy} onChange={(event) => {
        change({ [key]: choices.find(({ id }) => String(id) === event.currentTarget.value)!.id });
      }}>
        {choices.map(({ id, label: text }) => <option key={id} value={id}>{text}</option>)}
      </select>
    </label>
  );

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案，連結與書籤不會保留" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file, () => setRange(''))} />
      {source && (
        <section className="panel pdf-editor pdf-marks" aria-label={booklet ? '小冊子' : '多頁合一'} aria-busy={busy}>
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，排成新的檔案後簽章不會保留。</p>}
          <div className="pdf-marks__settings">
            <div className="field-grid">
              {select('排列方式', 'way', WAYS)}
              {!booklet && select('每張幾頁', 'perSheet', PER_SHEET.map((id) => ({ id, label: `${id} 頁` })))}
              {select('紙張', 'paper', [
                { id: 'a4', label: 'A4' }, { id: 'a3', label: 'A3' }, { id: 'letter', label: 'Letter' }, { id: 'same', label: '和原稿一樣大' },
              ])}
              {!booklet && select('紙張方向', 'turn', [{ id: 'auto', label: '自動（放到最大）' }, { id: 'portrait', label: '直式' }, { id: 'landscape', label: '橫式' }])}
              {options.way === 'flow' && select('順序', 'order', [
                { id: 'across', label: '由左到右' }, { id: 'down', label: '由上到下' }, { id: 'right', label: '由右到左（直書）' },
              ])}
              {booklet && (
                <label className="field">
                  <span className="field__label">裝訂在哪一邊</span>
                  <select className="field__input" value={options.order === 'right' ? 'right' : 'left'} disabled={busy}
                    onChange={(event) => change({ order: event.currentTarget.value === 'right' ? 'right' : 'across' })}>
                    <option value="left">左邊（橫書）</option>
                    <option value="right">右邊（直書）</option>
                  </select>
                </label>
              )}
              {select('間距', 'gap', [{ id: 'none', label: '不留' }, { id: 'small', label: '小' }, { id: 'large', label: '大' }])}
            </div>
            <label className="field">
              <span className="field__label">要放哪幾頁</span>
              <input className="field__input" value={range} placeholder="留白就是全部，或輸入 1,3-5" maxLength={4096} disabled={busy}
                aria-invalid={Boolean(problem)} onChange={(event) => {
                  setRange(event.currentTarget.value);
                  editor.setPage(0);
                  touch();
                }} />
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={options.border} disabled={busy} onChange={(event) => change({ border: event.currentTarget.checked })} />
              每一頁加上框線
            </label>
            {booklet && <p className="field__hint">列印時選「雙面列印」和「沿短邊翻面」，印好後疊在一起對折，頁次就會連續。{blank > 0 && `最後會多 ${blank} 頁空白。`}
              {sheetCount / 2 > FOLDABLE && '紙太多會不好對折，可以用「要放哪幾頁」分成幾本。'}</p>}
          </div>
          <div className="pdf-stage">
            {plan && (
              <>
                <PageTurner page={shown} count={sheetCount} unit={unit} disabled={busy} onPage={editor.setPage} />
                <SheetView preview={source.preview} plan={plan} at={shown} first={known!} />
              </>
            )}
          </div>
        </section>
      )}
      {source || loading ? (
        <ActionBar error={error} progress={editor.progress}
          status={loading ? '正在讀取 PDF…' : saving ? '正在排列頁面…' : status || problem || (plan ? `${pages.length} 頁排成 ${size}` : '正在讀取頁面…')}>
          {saving && <button type="button" className="btn btn--secondary" onClick={editor.cancel}>取消</button>}
          {source && plan && <ContinueButton disabled={busy} onUse={(deliver) => download(source, plan, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={busy || !plan} onClick={() => { if (plan) download(source, plan); }}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
