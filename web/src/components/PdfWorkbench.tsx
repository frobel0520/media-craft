import { useContext, useEffect, useRef, useState } from 'react';
import {
  PDF_MAX_BYTES, PDF_MAX_FILES, PDF_MAX_OUTPUT_PAGES,
  type PdfImageSize, type PdfInput, type PdfRequest, type PdfResponse,
} from '../lib/pdf-limits';
import { toArrangement, turnPages, type PdfPageItem } from '../lib/pdf-page-list';
import { currentWasmUrl } from '../lib/wasm-url';
import { FilePicker } from './FilePicker';
import { PdfPageGrid } from './PdfPageGrid';
import { PdfToImages, type PdfToImagesProps } from './PdfToImages';
import { CurrentEntry, ToolActive, ToolPane, useEntryMode } from './ToolPane';
import { usePdfPages } from './usePdfPages';

type Entry = PdfInput & { id: number };
type Mode = PdfRequest['type'] | 'export';
type Result = { url: string; pageCount: number };
const TIMEOUT_MS = 30_000;

const MODES: ReadonlyArray<{ id: Mode; title: string; desc: string }> = [
  { id: 'pages', title: '合併 PDF／擷取頁面', desc: '合併檔案，或只留需要的頁' },
  { id: 'arrange', title: '調整頁面', desc: '看著縮圖旋轉、刪除或重新排序' },
  { id: 'images', title: '圖片轉 PDF', desc: '每張圖片做成一頁，可調整順序' },
  { id: 'export', title: 'PDF 轉圖片', desc: '每頁存成一張 JPEG 或 PNG' },
];

export function PdfWorkbench(props: PdfToImagesProps) {
  const toolActive = useContext(ToolActive);
  const entry = useContext(CurrentEntry);
  const [mode, setMode] = useState<Mode>('pages');
  const [lists, setLists] = useState<Record<Mode, Entry[]>>({ pages: [], arrange: [], images: [], export: [] });
  const arranged = usePdfPages();
  const [message, setMessage] = useState('');
  const [size, setSize] = useState<PdfImageSize>('a4');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const nextId = useRef(0);
  const operation = useRef<{ worker: Worker; timer: number } | null>(null);
  const resultUrl = result?.url;
  const images = mode === 'images';
  const arrange = mode === 'arrange';
  const exporting = mode === 'export';
  const entries = lists[mode];

  function openMode(next: Mode) {
    setMode(next);
    setResult(null);
    setError('');
    setMessage('');
  }

  useEntryMode(MODES, busy, openMode);

  function stop() {
    const current = operation.current;
    if (!current) return;
    window.clearTimeout(current.timer);
    current.worker.terminate();
    operation.current = null;
  }

  useEffect(() => stop, []);
  useEffect(() => () => {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
  }, [resultUrl]);

  function update(next: Entry[]) {
    setLists((current) => ({ ...current, [mode]: next }));
    setError('');
    setResult(null);
  }

  function changePages(next: PdfPageItem[], done: string) {
    arranged.change(next);
    setError('');
    setResult(null);
    setMessage(done);
  }

  async function addPages(files: File[]) {
    setBusy(true);
    setError('');
    setResult(null);
    setMessage('');
    try {
      await arranged.add(files);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '無法讀取 PDF，請重試');
    } finally {
      setBusy(false);
    }
  }

  function addFiles(files: File[]) {
    if (!files.length) return;
    const total = [...entries.map(({ file }) => file), ...files];
    const extension = images ? /\.(jpe?g|png)$/i : /\.pdf$/i;
    if (files.some((file) => !file.size || !extension.test(file.name))) {
      setError(images ? '請選取非空白的 JPEG 或 PNG 圖片' : '請選取非空白的 .pdf 檔案');
      return;
    }
    if (arrange) {
      void addPages(files);
      return;
    }
    if (total.length > PDF_MAX_FILES || total.reduce((sum, file) => sum + file.size, 0) > PDF_MAX_BYTES) {
      setError('最多 20 個檔案，合計不得超過 32 MB');
      return;
    }
    update([...entries, ...files.map((file) => ({ file, range: '', id: ++nextId.current }))]);
  }

  function move(index: number, delta: number) {
    const next = [...entries];
    const other = index + delta;
    [next[index], next[other]] = [next[other], next[index]];
    update(next);
  }

  function exportPdf() {
    setBusy(true);
    setError('');
    setResult(null);
    setMessage('');
    function fail(message: string) {
      stop();
      setError(message);
      setBusy(false);
    }
    try {
      const worker = new Worker(new URL('../workers/pdf.worker.ts', import.meta.url), { type: 'module' });
      operation.current = {
        worker,
        timer: window.setTimeout(() => fail('處理逾時，請嘗試減少檔案或頁數'), TIMEOUT_MS),
      };
      worker.onmessage = ({ data }: MessageEvent<PdfResponse>) => {
        stop();
        setBusy(false);
        if (!data.ok) {
          setError(data.error);
          return;
        }
        const url = URL.createObjectURL(new Blob([data.buffer], { type: 'application/pdf' }));
        setResult({ url, pageCount: data.pageCount });
      };
      worker.onerror = worker.onmessageerror = () => fail('PDF 工作程序無法完成，請重試');
      const request: PdfRequest = images
        ? {
            type: 'images',
            files: entries.map(({ file }) => file),
            size,
            wasmUrl: currentWasmUrl(),
          }
        : arrange
          ? { type: 'arrange', ...toArrangement(arranged.pages) }
          : { type: 'pages', inputs: entries.map(({ file, range }) => ({ file, range })) };
      worker.postMessage(request);
    } catch {
      fail('無法啟動 PDF 工作程序，請重試');
    }
  }

  const empty = arrange ? !arranged.pages.length : !entries.length;
  const status = busy
    ? (operation.current ? '正在處理 PDF…' : '正在讀取 PDF…')
    : result ? `完成，共 ${result.pageCount} 頁` : message || (arrange && !empty ? '拖曳縮圖可以調整順序，也可以直接輸入頁次。' : '');
  const alert = error && <p role="alert" className="alert alert--error">{error}</p>;
  const exportActions = (
    <>
      <button type="button" className="btn btn--primary" disabled={busy || empty} onClick={exportPdf}>產生 PDF</button>
      {busy && operation.current && <button type="button" className="btn btn--secondary" onClick={() => {
        stop();
        setBusy(false);
      }}>中止</button>}
      {result && <a className="btn btn--secondary" href={result.url} download="media-craft.pdf">下載 PDF</a>}
    </>
  );

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">PDF 工具</h1>
        <p className="hero__desc">在瀏覽器內合併 PDF、擷取頁面、逐頁旋轉與排序，或把圖片和 PDF 互相轉換。</p>
      </section>
      <section className="panel" aria-label="處理方式">
        <div className="mode-switch mode-switch--four" role="radiogroup" aria-label="處理方式">
          {MODES.map((item) => (
            <button key={item.id} type="button" role="radio" aria-checked={mode === item.id} disabled={busy}
              className={`mode-card ${mode === item.id ? 'mode-card--active' : ''}`}
              onClick={() => openMode(item.id)}>
              <strong>{item.title}</strong>
              <span>{item.desc}</span>
            </button>
          ))}
        </div>
      </section>
      {exporting ? null : images ? (
        <FilePicker key="images" what="圖片" accept=".jpg,.jpeg,.png,image/jpeg,image/png" formats="JPEG、PNG" multiple
          limits={`最多 ${PDF_MAX_FILES} 張、合計 32 MB；單張最多 1,600 萬像素、任一邊最多 8,192 px，總計最多 4,000 萬像素`}
          disabled={busy} current={entries.length ? `已加入 ${entries.length} 張圖片` : undefined} onFiles={addFiles} />
      ) : arrange ? (
        <FilePicker key="arrange" what="PDF" accept=".pdf,application/pdf" formats="PDF" multiple
          limits={`最多 ${PDF_MAX_FILES} 份、合計 32 MB、${PDF_MAX_OUTPUT_PAGES} 頁；不支援加密檔案與互動表單`}
          disabled={busy} current={arranged.pages.length ? `已加入 ${arranged.pages.length} 頁` : undefined} onFiles={addFiles} />
      ) : (
        <FilePicker key="pages" what="PDF" accept=".pdf,application/pdf" formats="PDF" multiple
          limits={`最多 ${PDF_MAX_FILES} 份、合計 32 MB，輸出最多 ${PDF_MAX_OUTPUT_PAGES} 頁；不支援加密檔案與互動表單`}
          disabled={busy} current={entries.length ? `已加入 ${entries.length} 份 PDF` : undefined} onFiles={addFiles} />
      )}
      <section className="panel" aria-label="PDF 工作台"
        hidden={!error && (arrange ? !busy && !arranged.pages.length && !arranged.canUndo : entries.length === 0)}>
        {arrange && (
          <>
            {(arranged.pages.length > 0 || arranged.canUndo) && (
              <div className="pdf-file-actions">
                {exportActions}
                <button type="button" className="btn btn--secondary" disabled={busy || !arranged.pages.length}
                  onClick={() => changePages(turnPages(arranged.pages), '全部頁面已向右轉 90 度')}>全部旋轉</button>
                <button type="button" className="btn btn--secondary" disabled={busy || !arranged.canUndo}
                  onClick={() => {
                    arranged.undo();
                    setError('');
                    setResult(null);
                    setMessage('已復原上一個動作');
                  }}>復原</button>
                <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => {
                  arranged.clear();
                  setResult(null);
                  setError('');
                  setMessage('');
                }}>清空</button>
              </div>
            )}
            <p role="status">{status}</p>
            {alert}
            {arranged.pages.length > 0 && (
              <PdfPageGrid pages={arranged.pages} disabled={busy} loadThumbnail={arranged.thumbnail} onChange={changePages} />
            )}
          </>
        )}
        {entries.length > 0 && (
          <>
            {images && <label className="field pdf-page-size">
              <span className="field__label">頁面尺寸</span>
              <select className="field__input" value={size} disabled={busy} onChange={(event) => {
                setSize(event.currentTarget.value === 'original' ? 'original' : 'a4');
                setError('');
                setResult(null);
              }}>
                <option value="a4">A4 直式</option>
                <option value="original">依原圖尺寸（96 dpi）</option>
              </select>
            </label>}
            <ol className="pdf-file-list" aria-label="PDF 檔案順序">
              {entries.map(({ id, file, range }, index) => (
                <li key={id}>
                  <strong>{file.name}</strong>
                  {!images && <label className="field">
                    <span className="field__label">第 {index + 1} 份的頁碼</span>
                    <input className="field__input" value={range} placeholder="全部頁面（例如 1,3-5）"
                      maxLength={4096} disabled={busy}
                      onChange={(event) => update(entries.map((entry) => entry.id === id
                        ? { ...entry, range: event.target.value } : entry))} />
                  </label>}
                  <div className="pdf-file-actions">
                    <button type="button" className="btn btn--secondary" disabled={busy || index === 0}
                      aria-label={`上移第 ${index + 1} 份`} onClick={() => move(index, -1)}>上移</button>
                    <button type="button" className="btn btn--secondary" disabled={busy || index === entries.length - 1}
                      aria-label={`下移第 ${index + 1} 份`} onClick={() => move(index, 1)}>下移</button>
                    <button type="button" className="btn btn--ghost" disabled={busy}
                      aria-label={`移除第 ${index + 1} 份`} onClick={() => update(entries.filter((entry) => entry.id !== id))}>移除</button>
                  </div>
                </li>
              ))}
            </ol>
            <div className="pdf-file-actions">{exportActions}</div>
            <p role="status">{status}</p>
          </>
        )}
        {!arrange && alert}
      </section>
      <ToolPane active={toolActive && exporting} entry={entry}><PdfToImages {...props} /></ToolPane>
    </>
  );
}
