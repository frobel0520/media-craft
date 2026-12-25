import { useContext, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import {
  PDF_MAX_BYTES, PDF_MAX_FILES, PDF_MAX_OUTPUT_PAGES,
  type PdfImageSize, type PdfInput, type PdfRequest, type PdfResponse,
} from '../lib/pdf-limits';
import { toArrangement, turnPages, type PdfPageItem } from '../lib/pdf-page-list';
import { currentWasmUrl } from '../lib/wasm-url';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { ModeSwitch } from './ModeSwitch';
import { PdfCompress } from './PdfCompress';
import { PdfCrop } from './PdfCrop';
import { PdfDraw } from './PdfDraw';
import { PdfFill } from './PdfFill';
import { PdfFlatten } from './PdfFlatten';
import { PdfInfo } from './PdfInfo';
import { PdfMarks } from './PdfMarks';
import { PdfPageGrid } from './PdfPageGrid';
import { PdfPaper } from './PdfPaper';
import { PdfPictures } from './PdfPictures';
import { PdfProtect } from './PdfProtect';
import { PdfRedact } from './PdfRedact';
import { PdfSheets } from './PdfSheets';
import { PdfSign } from './PdfSign';
import { PdfSplit } from './PdfSplit';
import { PdfToImages, type PdfToImagesProps } from './PdfToImages';
import { ListTools, sortByName } from './SortableCards';
import { CurrentEntry, ToolActive, ToolPane, useEntryMode } from './ToolPane';
import { usePdfPages } from './usePdfPages';

type Entry = PdfInput & { id: number };
type Mode = PdfRequest['type'] | 'export' | 'pictures' | 'split' | 'crop' | 'paper' | 'sheets' | 'compress' | 'fill' | 'draw' | 'sign' | 'redact' | 'number' | 'watermark' | 'flatten' | 'info' | 'protect';
type Result = { url: string; file: File; pageCount: number };
const TIMEOUT_MS = 30_000;
/** 接在第一個檔名後面，下載後才分得出和原檔的差別。 */
const SUFFIXES: Record<PdfRequest['type'], string> = { pages: 'pages', arrange: 'arranged', images: 'images' };

const MODES: ReadonlyArray<{ id: Mode; title: string; desc: string }> = [
  { id: 'pages', title: '合併／擷取頁面', desc: '合併檔案，或只留需要的頁' },
  { id: 'arrange', title: '調整頁面', desc: '旋轉、刪除、排序或加空白頁' },
  { id: 'split', title: '拆成多份', desc: '每幾頁一份，或自己選' },
  { id: 'crop', title: '裁切頁面', desc: '去掉白邊，手機上字比較大' },
  { id: 'paper', title: '統一紙張大小', desc: '每一頁都改成 A4 或其他尺寸' },
  { id: 'sheets', title: '多頁合一', desc: '一張紙放好幾頁，或做成小冊子' },
  { id: 'compress', title: '壓縮 PDF', desc: '縮小圖片，文字不變' },
  { id: 'fill', title: '填寫文字', desc: '填表單、打勾、寫日期' },
  { id: 'draw', title: '畫重點與標註', desc: '螢光筆、底線、箭頭與手寫' },
  { id: 'sign', title: '簽名', desc: '手寫，或放上簽名圖' },
  { id: 'redact', title: '塗黑個資', desc: '真的移除底下的文字' },
  { id: 'number', title: '加頁碼', desc: '可以跳過封面' },
  { id: 'watermark', title: '加浮水印', desc: '標示用途或放上商標' },
  { id: 'flatten', title: '固定表單與註解', desc: '欄位不能再改，或移除註解' },
  { id: 'info', title: '文件資訊', desc: '查看或清除作者、標題與軟體' },
  { id: 'protect', title: '加密碼', desc: '打開時要輸入密碼' },
  { id: 'images', title: '圖片轉 PDF', desc: '每張圖片做成一頁，可調整順序' },
  { id: 'export', title: 'PDF 轉圖片', desc: '每頁存成一張 JPEG 或 PNG' },
  { id: 'pictures', title: '取出圖片', desc: '拿到裡面原本的照片與插圖' },
];

export function PdfWorkbench(props: PdfToImagesProps) {
  const toolActive = useContext(ToolActive);
  const entry = useContext(CurrentEntry);
  const [mode, setMode] = useState<Mode>('pages');
  const [lists, setLists] = useState<Record<Mode, Entry[]>>({ pages: [], arrange: [], images: [], export: [], pictures: [], split: [], crop: [], paper: [], sheets: [], compress: [], fill: [], draw: [], sign: [], redact: [], number: [], watermark: [], flatten: [], info: [], protect: [] });
  const arranged = usePdfPages();
  const [message, setMessage] = useState('');
  const [size, setSize] = useState<PdfImageSize>('a4');
  /** 雙面列印：每份補成偶數頁。 */
  const [even, setEven] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const nextId = useRef(0);
  const operation = useRef<{ worker: Worker; timer: number } | null>(null);
  const resultUrl = result?.url;
  const images = mode === 'images';
  const arrange = mode === 'arrange';
  /** 這幾種各有自己的選檔區與操作列。 */
  const separate = !(mode === 'pages' || arrange || images);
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
      setError(errorMessage(failure, '無法讀取 PDF，請重試'));
    } finally {
      setBusy(false);
    }
  }

  function addFiles(files: File[]) {
    if (!files.length) return;
    const total = [...entries.map(({ file }) => file), ...files];
    const extension = images ? /\.(jpe?g|png)$/i : /\.pdf$/i;
    if (files.some((file) => !file.size || !extension.test(file.name))) {
      setError(images ? '請選取 JPEG 或 PNG 圖片，而且檔案不能是空的' : '請選取 PDF，而且檔案不能是空的');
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
        timer: window.setTimeout(() => fail('處理太久已停止，請減少檔案或頁數再試'), TIMEOUT_MS),
      };
      worker.onmessage = ({ data }: MessageEvent<PdfResponse>) => {
        stop();
        setBusy(false);
        if (!data.ok) {
          setError(data.error);
          return;
        }
        const first = arrange ? arranged.pages[0].file : entries[0].file;
        const name = `${first.name.replace(/\.[^.]+$/, '')}-${request.type === 'pages' && entries.length > 1 ? 'merged' : SUFFIXES[request.type]}.pdf`;
        const file = new File([data.buffer], name, { type: 'application/pdf' });
        setResult({ url: URL.createObjectURL(file), file, pageCount: data.pageCount });
      };
      worker.onerror = worker.onmessageerror = () => fail('無法產生 PDF，請重試');
      const request: PdfRequest = images
        ? {
            type: 'images',
            files: entries.map(({ file }) => file),
            size,
            wasmUrl: currentWasmUrl(),
          }
        : arrange
          ? { type: 'arrange', ...toArrangement(arranged.pages) }
          : { type: 'pages', inputs: entries.map(({ file, range }) => ({ file, range })), even: even && entries.length > 1 };
      worker.postMessage(request);
    } catch {
      fail('無法產生 PDF，請重新整理頁面後再試');
    }
  }

  const empty = arrange ? !arranged.pages.length : !entries.length;
  const count = arrange ? `${arranged.pages.length} 頁` : `${entries.length} ${images ? '張圖片' : '份 PDF'}`;
  const status = busy
    ? (operation.current ? '正在處理 PDF…' : '正在讀取 PDF…')
    : result ? `完成，共 ${result.pageCount} 頁` : message || count;
  const unit = images ? '張' : '份';

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">PDF 工具</h1>
        <p className="hero__desc">合併、拆開、裁切、統一紙張大小、多頁合一、壓縮、填寫、畫重點、簽名、塗黑個資、加頁碼、浮水印與密碼、固定表單、清除作者資訊，也能把圖片和 PDF 互相轉換，或取出裡面的圖片。檔案不會離開你的裝置。</p>
      </section>
      <section className="panel" aria-label="處理方式">
        <ModeSwitch label="處理方式" modes={MODES} value={mode} disabled={busy} onChange={openMode} />
      </section>
      {separate ? null : images ? (
        <FilePicker key="images" what="圖片" accept=".jpg,.jpeg,.png,image/jpeg,image/png" formats="JPEG、PNG" multiple
          limits={`最多 ${PDF_MAX_FILES} 張、合計 32 MB；單張最多 1,600 萬像素，任一邊最多 8,192 px，全部合計最多 4,000 萬像素`}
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
        hidden={arrange ? !arranged.pages.length && !arranged.canUndo : entries.length === 0}>
        {arrange && (
          <>
            {(arranged.pages.length > 0 || arranged.canUndo) && (
              <ListTools count={count} disabled={busy} onClear={() => {
                arranged.clear();
                setResult(null);
                setError('');
                setMessage('');
              }}>
                <button type="button" className="btn btn--secondary" disabled={busy || !arranged.pages.length}
                  onClick={() => changePages(turnPages(arranged.pages), '全部頁面已向右轉 90 度')}>全部旋轉</button>
                <button type="button" className="btn btn--secondary" disabled={busy || !arranged.canUndo}
                  onClick={() => {
                    arranged.undo();
                    setError('');
                    setResult(null);
                    setMessage('已復原上一個動作');
                  }}>復原</button>
              </ListTools>
            )}
            {arranged.pages.length > 1 && <p className="field__hint">拖曳縮圖可以調整順序，也可以直接輸入頁次。</p>}
            {arranged.pages.length > 0 && (
              <PdfPageGrid pages={arranged.pages} disabled={busy} full={arranged.pages.length >= PDF_MAX_OUTPUT_PAGES} loadThumbnail={arranged.thumbnail} onChange={changePages} />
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
                <option value="original">和圖片一樣大</option>
              </select>
            </label>}
            <ListTools count={count} disabled={busy} onSort={entries.length > 1 ? () => update(sortByName(entries)) : undefined} onClear={() => update([])} />
            <ol className="pdf-file-list" aria-label={images ? '圖片順序' : 'PDF 順序'}>
              {entries.map(({ id, file, range }, index) => (
                <li key={id}>
                  <strong>{file.name}</strong>
                  {!images && <label className="field">
                    <span className="field__label">要保留的頁碼</span>
                    <input className="field__input" value={range} placeholder="留白就是全部，或輸入 1,3-5" aria-label={`第 ${index + 1} 份要保留的頁碼`}
                      maxLength={4096} disabled={busy}
                      onChange={(event) => update(entries.map((entry) => entry.id === id
                        ? { ...entry, range: event.target.value } : entry))} />
                  </label>}
                  <div className="pdf-file-actions">
                    <button type="button" className="btn btn--secondary" disabled={busy || index === 0}
                      aria-label={`上移第 ${index + 1} ${unit}`} onClick={() => move(index, -1)}>上移</button>
                    <button type="button" className="btn btn--secondary" disabled={busy || index === entries.length - 1}
                      aria-label={`下移第 ${index + 1} ${unit}`} onClick={() => move(index, 1)}>下移</button>
                    <button type="button" className="btn btn--ghost" disabled={busy}
                      aria-label={`移除第 ${index + 1} ${unit}`} onClick={() => update(entries.filter((entry) => entry.id !== id))}>移除</button>
                  </div>
                </li>
              ))}
            </ol>
            {mode === 'pages' && entries.length > 1 && (
              <label className="checkbox-row">
                <input type="checkbox" checked={even} disabled={busy} onChange={(event) => {
                  setEven(event.currentTarget.checked);
                  setResult(null);
                }} />
                雙面列印用：頁數是單數的檔案後面補一張空白頁，下一份就會從正面開始
              </label>
            )}
          </>
        )}
      </section>
      {!separate && (empty && !busy && !(arrange && arranged.canUndo)
        ? error && <p role="alert" className="alert alert--error">{error}</p>
        : (
          <ActionBar error={error} status={status}>
            <button type="button" className={`btn ${result ? 'btn--secondary' : 'btn--primary'}`} disabled={busy || empty} onClick={exportPdf}>產生 PDF</button>
            {busy && operation.current && <button type="button" className="btn btn--secondary" onClick={() => {
              stop();
              setBusy(false);
            }}>取消</button>}
            {result && <ContinueButton onUse={(deliver) => deliver(result.file)} />}
            {result && <a className="btn btn--primary" href={result.url} download={result.file.name}>下載 PDF</a>}
          </ActionBar>
        ))}
      <ToolPane active={toolActive && mode === 'export'} entry={entry}><PdfToImages {...props} /></ToolPane>
      <ToolPane active={toolActive && mode === 'pictures'} entry={entry}><PdfPictures {...props} /></ToolPane>
      <ToolPane active={toolActive && mode === 'split'} entry={entry}><PdfSplit {...props} /></ToolPane>
      <ToolPane active={toolActive && mode === 'crop'} entry={entry}><PdfCrop /></ToolPane>
      <ToolPane active={toolActive && mode === 'paper'} entry={entry}><PdfPaper /></ToolPane>
      <ToolPane active={toolActive && mode === 'sheets'} entry={entry}><PdfSheets /></ToolPane>
      <ToolPane active={toolActive && mode === 'compress'} entry={entry}><PdfCompress /></ToolPane>
      <ToolPane active={toolActive && mode === 'fill'} entry={entry}><PdfFill /></ToolPane>
      <ToolPane active={toolActive && mode === 'draw'} entry={entry}><PdfDraw /></ToolPane>
      <ToolPane active={toolActive && mode === 'sign'} entry={entry}><PdfSign /></ToolPane>
      <ToolPane active={toolActive && mode === 'redact'} entry={entry}><PdfRedact /></ToolPane>
      <ToolPane active={toolActive && mode === 'number'} entry={entry}><PdfMarks kind="number" /></ToolPane>
      <ToolPane active={toolActive && mode === 'watermark'} entry={entry}><PdfMarks kind="watermark" /></ToolPane>
      <ToolPane active={toolActive && mode === 'flatten'} entry={entry}><PdfFlatten /></ToolPane>
      <ToolPane active={toolActive && mode === 'info'} entry={entry}><PdfInfo /></ToolPane>
      <ToolPane active={toolActive && mode === 'protect'} entry={entry}><PdfProtect /></ToolPane>
    </>
  );
}
