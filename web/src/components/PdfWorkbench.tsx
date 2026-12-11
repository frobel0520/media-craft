import { useEffect, useRef, useState } from 'react';
import {
  PDF_MAX_BYTES, PDF_MAX_FILES, PDF_MAX_OUTPUT_PAGES,
  type PdfInput, type PdfResponse,
} from '../lib/pdf-limits';

type Entry = PdfInput & { id: number };
type Result = { url: string; pageCount: number };
const TIMEOUT_MS = 30_000;

export function PdfWorkbench() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const nextId = useRef(0);
  const operation = useRef<{ worker: Worker; timer: number } | null>(null);
  const resultUrl = result?.url;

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
    setEntries(next);
    setError('');
    setResult(null);
  }

  function addFiles(files: File[]) {
    if (!files.length) return;
    const total = [...entries.map(({ file }) => file), ...files];
    if (files.some((file) => !file.size || !/\.pdf$/i.test(file.name))) {
      setError('請選取非空白的 .pdf 檔案');
      return;
    }
    if (total.length > PDF_MAX_FILES || total.reduce((sum, file) => sum + file.size, 0) > PDF_MAX_BYTES) {
      setError('最多 20 份 PDF，合計不得超過 32 MiB');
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
      worker.postMessage(entries.map(({ file, range }) => ({ file, range })));
    } catch {
      fail('無法啟動 PDF 工作程序，請重試');
    }
  }

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">PDF 合併與頁面擷取</h1>
        <p className="hero__desc">依序合併檔案或擷取指定頁面，PDF 在瀏覽器內處理。</p>
      </section>
      <section className="panel" aria-label="PDF 工作台">
        <label className="field">
          <span className="field__label">選取 PDF</span>
          <input type="file" accept=".pdf,application/pdf" multiple disabled={busy} onChange={(event) => {
            addFiles(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = '';
          }} />
        </label>
        <p className="muted">最多 {PDF_MAX_FILES} 份、合計 32 MiB，輸出最多 {PDF_MAX_OUTPUT_PAGES} 頁。加密檔案與互動表單不支援。</p>
        {entries.length > 0 && (
          <>
            <ol className="pdf-file-list" aria-label="PDF 檔案順序">
              {entries.map(({ id, file, range }, index) => (
                <li key={id}>
                  <strong>{file.name}</strong>
                  <label className="field">
                    <span className="field__label">第 {index + 1} 份的頁碼</span>
                    <input className="field__input" value={range} placeholder="全部頁面（例如 1,3-5）"
                      maxLength={4096} disabled={busy}
                      onChange={(event) => update(entries.map((entry) => entry.id === id
                        ? { ...entry, range: event.target.value } : entry))} />
                  </label>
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
            <div className="pdf-file-actions">
              <button type="button" className="btn btn--primary" disabled={busy} onClick={exportPdf}>產生 PDF</button>
              {busy && <button type="button" className="btn btn--secondary" onClick={() => {
                stop();
                setBusy(false);
              }}>中止</button>}
              {result && <a className="btn btn--secondary" href={result.url} download="media-craft.pdf">下載 PDF</a>}
            </div>
            <p role="status">{busy ? '正在處理 PDF…' : result ? `完成，共 ${result.pageCount} 頁` : ''}</p>
          </>
        )}
        {error && <p role="alert" className="alert alert--error">{error}</p>}
      </section>
    </>
  );
}
