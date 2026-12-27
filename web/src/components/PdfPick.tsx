import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { runPdf } from '../lib/pdf-job';
import { PDF_MAX_BYTES, PDF_MERGE_MAX_PAGES } from '../lib/pdf-limits';
import type { PdfPreview } from '../lib/pdf-preview';
import { formatPdfPages } from '../lib/pdf-range';
import { saveFile, type Deliver } from '../lib/save-file';
import { currentWasmUrl } from '../lib/wasm-url';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { FormNote } from './FormNote';
import { PagePickGrid, PagePickTools, PageRangeField, usePagePick } from './PagePicker';

const MAKING = '正在產生 PDF…';

/** 看縮圖選頁，只留下選的，或刪掉選的。 */
export function PdfPick({ remove = false }: { remove?: boolean }) {
  const [source, setSource] = useState<{ id: number; file: File; preview: PdfPreview } | null>(null);
  const [work, setWork] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const nextId = useRef(0);
  const open = useRef<PdfPreview | null>(null);
  const running = useRef<AbortController | null>(null);
  const pageCount = source?.preview.pageCount ?? 0;
  const pick = usePagePick(pageCount, PDF_MERGE_MAX_PAGES, () => {
    setMessage('');
    setError('');
  });
  const { selected } = pick;
  const busy = work !== '';

  useEffect(() => () => {
    running.current?.abort();
    open.current?.close();
  }, []);

  async function openFile(file: File) {
    setWork('正在讀取 PDF…');
    setError('');
    try {
      // 顯示頁面的元件較大，用到時才載入。
      const { openPdfPreview } = await import('../lib/pdf-preview');
      const preview = await openPdfPreview(file);
      open.current?.close();
      open.current = preview;
      setSource({ id: ++nextId.current, file, preview });
      pick.start(preview.pageCount, false);
    } catch (failure) {
      setError(errorMessage(failure, '無法讀取 PDF，請重試'));
    } finally {
      setWork('');
    }
  }

  const left = remove ? pageCount - selected.length : selected.length;
  const missing = pick.error || (!selected.length ? `請點要${remove ? '刪除' : '留下'}的頁` : left === 0 ? '至少要留下一頁' : '');

  async function make(deliver: Deliver) {
    if (!source) return;
    const chosen = new Set(selected);
    const kept = remove ? Array.from({ length: pageCount }, (_, page) => page).filter((page) => !chosen.has(page)) : selected;
    const { signal } = running.current = new AbortController();
    setWork(MAKING);
    setMessage('');
    setError('');
    try {
      const made = await runPdf({
        type: 'merge', inputs: [{ file: source.file, range: formatPdfPages(kept) }], even: false, size: 'original', wasmUrl: currentWasmUrl(),
      }, signal);
      const file = new File([made.buffer], source.file.name.replace(/(\.pdf)?$/i, '-pages.pdf'), { type: 'application/pdf' });
      deliver(file);
      setMessage(`完成，共 ${made.pageCount} 頁，${formatBytes(file.size)}`);
    } catch (failure) {
      if (signal.aborted) setMessage('已取消');
      else setError(errorMessage(failure, '無法產生 PDF，請重試'));
    } finally {
      setWork('');
    }
  }

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${pageCount} 頁）` : undefined} onFiles={([file]) => void openFile(file!)} />
      <section className="panel" aria-label={remove ? '刪除 PDF 頁面' : '擷取 PDF 頁面'} aria-busy={busy} hidden={!source}>
        {source && (
          <>
            <PageRangeField label={remove ? '要刪除的頁' : '要留下的頁'} pick={pick} disabled={busy} />
            <FormNote files={[{ name: source.file.name, signed: source.preview.signed, hasForm: source.preview.hasForm }]} />
            <PagePickTools pick={pick} disabled={busy} />
            <PagePickGrid key={source.id} name={source.file.name} preview={source.preview} pick={pick} disabled={busy} removing={remove} />
          </>
        )}
      </section>
      {source || busy ? (
        <ActionBar error={error} status={work || message || missing || (remove ? `刪除 ${selected.length} 頁，留下 ${left} 頁` : `留下 ${left} 頁`)}>
          {work === MAKING && <button type="button" className="btn btn--secondary" onClick={() => running.current?.abort()}>取消</button>}
          {!busy && <ContinueButton disabled={missing !== ''} onUse={(deliver) => void make(deliver)} />}
          <button type="button" className="btn btn--primary" disabled={busy || missing !== ''} onClick={() => void make(saveFile)}>下載 PDF</button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
