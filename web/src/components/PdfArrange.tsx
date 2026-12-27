import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { runPdf } from '../lib/pdf-job';
import { PDF_MAX_FILES, PDF_MAX_OUTPUT_PAGES } from '../lib/pdf-limits';
import { toArrangement, turnPages, type PdfPageItem } from '../lib/pdf-page-list';
import { saveFile, type Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { FormNote } from './FormNote';
import { PdfPageGrid } from './PdfPageGrid';
import { ListTools } from './SortableCards';
import { usePdfPages } from './usePdfPages';

const MAKING = '正在產生 PDF…';

/** 看縮圖調整每一頁的順序與方向，也能刪除或插入空白頁。 */
export function PdfArrange() {
  const arranged = usePdfPages();
  const { pages, canUndo } = arranged;
  const [work, setWork] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const running = useRef<AbortController | null>(null);
  const busy = work !== '';

  useEffect(() => () => running.current?.abort(), []);

  function say(done: string) {
    setMessage(done);
    setError('');
  }

  function change(next: PdfPageItem[], done: string) {
    arranged.change(next);
    say(done);
  }

  async function addFiles(files: File[]) {
    setWork('正在讀取 PDF…');
    say('');
    try {
      await arranged.add(files);
    } catch (failure) {
      setError(errorMessage(failure, '無法讀取 PDF，請重試'));
    } finally {
      setWork('');
    }
  }

  async function make(deliver: Deliver) {
    const { signal } = running.current = new AbortController();
    setWork(MAKING);
    say('');
    try {
      const { buffer, pageCount } = await runPdf({ type: 'arrange', ...toArrangement(pages) }, signal);
      const file = new File([buffer], pages[0]!.file.name.replace(/(\.pdf)?$/i, '-arranged.pdf'), { type: 'application/pdf' });
      deliver(file);
      setMessage(`完成，共 ${pageCount} 頁，${formatBytes(file.size)}`);
    } catch (failure) {
      if (signal.aborted) setMessage('已取消');
      else setError(errorMessage(failure, '無法產生 PDF，請重試'));
    } finally {
      setWork('');
    }
  }

  const count = `${pages.length} 頁`;
  const started = pages.length > 0 || canUndo;
  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" multiple
        limits={`最多 ${PDF_MAX_FILES} 份、合計 100 MB、${PDF_MAX_OUTPUT_PAGES} 頁；不支援加密檔案`}
        disabled={busy} current={pages.length ? `已加入 ${count}` : undefined} onFiles={(files) => void addFiles(files)} />
      <section className="panel" aria-label="PDF 頁面" aria-busy={busy} hidden={!started}>
        {started && (
          <ListTools count={count} disabled={busy} onClear={() => {
            arranged.clear();
            say('');
          }}>
            <button type="button" className="btn btn--secondary" disabled={busy || !pages.length}
              onClick={() => change(turnPages(pages), '全部頁面已向右轉 90 度')}>全部旋轉</button>
            <button type="button" className="btn btn--secondary" disabled={busy || !canUndo} onClick={() => {
              arranged.undo();
              say('已復原上一個動作');
            }}>復原</button>
          </ListTools>
        )}
        <FormNote files={arranged.forms} />
        {pages.length > 1 && <p className="field__hint">拖曳縮圖可以調整順序，也可以直接輸入頁次。</p>}
        {pages.length > 0 && (
          <PdfPageGrid pages={pages} disabled={busy} full={pages.length >= PDF_MAX_OUTPUT_PAGES} loadThumbnail={arranged.thumbnail} onChange={change} />
        )}
      </section>
      {started || busy ? (
        <ActionBar error={error} status={work || message || count}>
          {work === MAKING && <button type="button" className="btn btn--secondary" onClick={() => running.current?.abort()}>取消</button>}
          {!busy && pages.length > 0 && <ContinueButton onUse={(deliver) => void make(deliver)} />}
          <button type="button" className="btn btn--primary" disabled={busy || !pages.length} onClick={() => void make(saveFile)}>下載 PDF</button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
