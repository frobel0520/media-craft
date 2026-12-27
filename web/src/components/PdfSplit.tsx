import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { partName } from '../lib/media-split-plan';
import { splitByBookmarks } from '../lib/pdf-bookmark-list';
import type { Bookmark } from '../lib/pdf-bookmarks';
import { readOutline } from '../lib/pdf-job';
import { PDF_SPLIT_MAX_BYTES, PDF_SPLIT_MAX_PARTS, type PdfSplitRequest, type PdfSplitResponse } from '../lib/pdf-limits';
import type { PdfPreview } from '../lib/pdf-preview';
import { formatPdfPages, formatPdfPart, type PdfPart } from '../lib/pdf-range';
import { partFileName, splitAt, splitEvery, toggleCut } from '../lib/pdf-split';
import { saveFile } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { DownloadList } from './DownloadList';
import { FilePicker } from './FilePicker';
import { FormNote } from './FormNote';
import { ModeSwitch } from './ModeSwitch';
import { NumberField } from './NumberField';
import type { PdfToImagesProps } from './PdfToImages';
import { LazyThumbnail } from './SortableCards';

type Source = { id: number; file: File; preview: PdfPreview };
type Way = 'every' | 'marks' | 'cuts';
/** 依書籤分開時，每一份有自己的名稱。 */
type Part = PdfPart & { title?: string };

const WAYS: ReadonlyArray<{ id: Way; title: string; desc: string }> = [
  { id: 'every', title: '固定頁數', desc: '每幾頁一份，例如每頁一份' },
  { id: 'marks', title: '依書籤', desc: '每一章一份，檔名用書籤的名稱' },
  { id: 'cuts', title: '自己選', desc: '看縮圖選從哪一頁分開，或輸入頁碼' },
];

/** 把一份 PDF 拆成好幾份。 */
export function PdfSplit({ wasmReady, buildZip }: PdfToImagesProps) {
  const [source, setSource] = useState<Source | null>(null);
  const [way, setWay] = useState<Way>('every');
  const [every, setEvery] = useState(1);
  /** 每一份的頁碼，例如 `1-3,4-8`。 */
  const [ranges, setRanges] = useState('');
  /** 檔案裡的書籤；選「依書籤」時才讀，還沒讀完是 null。 */
  const [bookmarks, setBookmarks] = useState<readonly Bookmark[] | null>(null);
  /** 看到書籤的第幾層，從 0 起算。 */
  const [depth, setDepth] = useState(0);
  const [files, setFiles] = useState<File[]>([]);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  /** 0–100；沒有在拆時是 null。 */
  const [progress, setProgress] = useState<number | null>(null);
  const [zipping, setZipping] = useState(false);
  const nextId = useRef(0);
  const open = useRef<PdfPreview | null>(null);
  const worker = useRef<Worker | null>(null);
  const pageCount = source?.preview.pageCount ?? 0;
  /** 份數有上限，頁數很多時每份不能太少頁。只在這份檔案調整，換一份就回到使用者選的頁數。 */
  const least = Math.ceil(pageCount / PDF_SPLIT_MAX_PARTS);
  const size = Math.max(least, Math.min(every, pageCount - 1));
  const busy = loading || progress !== null || zipping;

  useEffect(() => () => {
    worker.current?.terminate();
    open.current?.close();
  }, []);

  useEffect(() => {
    if (!source || way !== 'marks' || bookmarks) return;
    const controller = new AbortController();
    readOutline(source.file, controller.signal).then((read) => setBookmarks(read.bookmarks), (failure) => {
      if (!controller.signal.aborted) setError(errorMessage(failure, '無法讀取書籤，請重試'));
    });
    return () => controller.abort();
  }, [source, way, bookmarks]);

  /** 跳得到頁面的書籤有幾層。 */
  const depths = [...new Set(bookmarks?.flatMap(({ page, level }) => (page === null ? [] : [level])))].sort((a, b) => a - b);
  let parts: Part[] = [];
  let problem = '';
  if (source) {
    try {
      parts = way === 'every' ? splitEvery(pageCount, size) : way === 'cuts' ? splitAt(ranges, pageCount) : splitByBookmarks(bookmarks ?? [], depths[Math.min(depth, depths.length - 1)] ?? 0, pageCount);
      if (way === 'marks' && !parts.length) problem = bookmarks ? '這份 PDF 沒有書籤，可以先用「PDF 加書籤」' : '正在讀取書籤…';
      if (parts.length > PDF_SPLIT_MAX_PARTS) problem = `一次最多拆成 ${PDF_SPLIT_MAX_PARTS} 份，現在是 ${parts.length} 份`;
    } catch (failure) {
      problem = (failure as Error).message;
    }
  }
  const whole = parts.length === 1 && parts[0].last - parts[0].first + 1 === pageCount;
  /** 每一頁屬於哪一份；同一頁可以在好幾份裡，這裡只標第一個。 */
  const owner = Array.from({ length: pageCount }, () => -1);
  parts.forEach(({ first, last }, index) => {
    for (let page = first; page <= last; page++) if (owner[page] < 0) owner[page] = index;
  });
  const left = problem ? [] : owner.flatMap((index, page) => (index < 0 ? [page] : []));

  function reset() {
    setFiles([]);
    setStatus('');
    setError('');
  }

  function stop() {
    worker.current?.terminate();
    worker.current = null;
    setProgress(null);
  }

  async function openFile(file: File) {
    setLoading(true);
    setError('');
    try {
      const { openPdfPreview } = await import('../lib/pdf-preview');
      const preview = await openPdfPreview(file);
      if (preview.pageCount < 2) {
        preview.close();
        throw new Error(`${file.name} 只有一頁，不用拆開`);
      }
      open.current?.close();
      open.current = preview;
      setSource({ id: ++nextId.current, file, preview });
      setRanges(`1-${preview.pageCount}`);
      setBookmarks(null);
      setDepth(0);
      reset();
    } catch (failure) {
      setError(errorMessage(failure, '無法讀取 PDF，請重試'));
    } finally {
      setLoading(false);
    }
  }

  function split(file: File) {
    reset();
    setProgress(0);
    const fail = (message: string) => {
      stop();
      setError(message);
    };
    try {
      const running = new Worker(new URL('../workers/pdf.worker.ts', import.meta.url), { type: 'module' });
      worker.current = running;
      running.onmessage = ({ data }: MessageEvent<PdfSplitResponse>) => {
        if (data.ok === null) {
          setProgress(Math.round((data.done / data.total) * 100));
          return;
        }
        if (!data.ok) {
          fail(data.error);
          return;
        }
        stop();
        const made = data.buffers.map((buffer, index) => {
          const { title } = parts[index];
          return new File([buffer], title === undefined ? partFileName(file.name, parts[index], pageCount) : partName(file.name, index, parts.length, title, 'pdf'), { type: 'application/pdf' });
        });
        setFiles(made);
        setStatus(`完成 ${made.length} 份，合計 ${formatBytes(made.reduce((sum, { size }) => sum + size, 0))}`);
      };
      running.onerror = running.onmessageerror = () => fail('無法拆開這份 PDF，檔案可能太大或已損壞');
      running.postMessage({ type: 'split', file, parts: parts.map(({ first, last }) => ({ first, last })) } satisfies PdfSplitRequest);
    } catch {
      fail('無法拆開 PDF，請重新整理頁面後再試');
    }
  }

  async function download() {
    if (files.length === 1) {
      saveFile(files[0]);
      return;
    }
    setZipping(true);
    setError('');
    try {
      const zip = await buildZip(await Promise.all(files.map(async (file) => ({ name: file.name, buffer: await file.arrayBuffer() }))));
      saveFile(new File([zip], source!.file.name.replace(/(\.pdf)?$/i, '-split.zip'), { type: 'application/zip' }));
    } catch {
      setError('無法打包 ZIP，請減少份數再試，或逐份下載');
    } finally {
      setZipping(false);
    }
  }

  const rest = pageCount % size;
  const everyHint = `共 ${parts.length} 份${rest ? `，最後一份 ${rest} 頁` : ''}`;
  const idle = problem || (whole ? (way === 'marks' ? '只有一份，請分到下一層，或改用其他分法' : '還沒有分開，請先選從哪一頁分開') : `會拆成 ${parts.length} 份`);

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF"
        limits={`最大 100 MB，最多拆成 ${PDF_SPLIT_MAX_PARTS} 份；不支援加密檔案`} maxBytes={PDF_SPLIT_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${pageCount} 頁）` : undefined}
        onFiles={([file]) => void openFile(file)} />
      <section className="panel pdf-split" aria-label="PDF 拆成多份" aria-busy={busy} hidden={!source}>
        {source && (
          <>
            <ModeSwitch label="怎麼分" modes={WAYS} value={way} disabled={busy} onChange={(next) => {
              setWay(next);
              reset();
            }} />
            <div className="field-grid">
              {way === 'every' ? (
                <NumberField key={source.id} id="pdf-split-every" label="每份幾頁" value={size} min={least} max={pageCount - 1} hint={everyHint}
                  onChange={(value) => {
                    setEvery(value);
                    reset();
                  }} />
              ) : way === 'marks' ? (
                <label className="field">
                  <span className="field__label">分到第幾層書籤</span>
                  <select className="field__input" value={Math.min(depth, Math.max(0, depths.length - 1))} disabled={busy || depths.length < 2} onChange={(event) => {
                    setDepth(Number(event.currentTarget.value));
                    reset();
                  }}>
                    {(depths.length ? depths : [0]).map((level, index) => <option key={level} value={index}>{index ? `第 ${index + 1} 層也分開` : '只看最上層'}</option>)}
                  </select>
                  <span className="field__hint">{problem || `共 ${parts.length} 份`}</span>
                </label>
              ) : (
                <label className="field">
                  <span className="field__label">每一份的頁碼</span>
                  <input className="field__input" value={ranges} placeholder="例如 1-3,4-8" maxLength={4096} disabled={busy}
                    aria-invalid={Boolean(problem)} onChange={(event) => {
                      setRanges(event.currentTarget.value);
                      reset();
                    }} />
                  <span className="field__hint">{problem || '用逗號分開，每一段是一份。也可以在下面的縮圖按「從這頁分開」'}</span>
                </label>
              )}
            </div>
            <FormNote files={[{ name: source.file.name, signed: source.preview.signed, hasForm: source.preview.hasForm }]} />
            {left.length > 0 && <p className="alert alert--note">第 {formatPdfPages(left)} 頁不在任何一份裡，不會輸出。</p>}
            {files.length > 0 && (
              <DownloadList label="拆好的檔案" disabled={busy} files={files.map((file, index) => ({
                name: file.name,
                detail: `第 ${formatPdfPart(parts[index])} 頁，${formatBytes(file.size)}`,
                onDownload: () => saveFile(file),
              }))} />
            )}
            <ul key={source.id} className="pdf-pages" aria-label="PDF 頁面">
              {owner.map((index, page) => {
                const cut = way === 'cuts' && page > 0 && !problem ? toggleCut(parts, page) : null;
                return (
                  <li key={page} className={`pdf-page ${index < 0 ? 'pdf-page--left' : parts[index].first === page && page > 0 ? 'pdf-page--before' : ''}`}>
                    <span className="pdf-page__thumb">
                      <LazyThumbnail name={`${source.file.name} 第 ${page + 1} 頁`} load={(isWanted) => source.preview.thumbnail(page, isWanted)} />
                    </span>
                    <p className="pdf-page__name">
                      <strong>第 {page + 1} 頁</strong>
                      <span>{index < 0 ? '不輸出' : parts[index].title && parts[index].first === page ? parts[index].title : `第 ${index + 1} 份`}</span>
                    </p>
                    {cut && (
                      <button type="button" className="btn btn--secondary" disabled={busy}
                        aria-label={cut.joined ? `第 ${page + 1} 頁和前一頁合在一起` : `從第 ${page + 1} 頁分開`}
                        onClick={() => {
                          setRanges(cut.parts.map(formatPdfPart).join(','));
                          reset();
                        }}>{cut.joined ? '合回前一份' : '從這頁分開'}</button>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>
      {source || loading ? (
        <ActionBar error={error} progress={progress}
          status={loading ? '正在讀取 PDF…' : progress !== null ? '正在拆開 PDF…' : zipping ? '正在打包 ZIP…' : status || idle}>
          {source && (
            <button type="button" className={`btn ${files.length ? 'btn--secondary' : 'btn--primary'}`} disabled={busy || Boolean(problem) || whole}
              onClick={() => split(source.file)}>拆開</button>
          )}
          {progress !== null && <button type="button" className="btn btn--secondary" onClick={() => {
            stop();
            setStatus('已取消');
          }}>取消</button>}
          {files.length > 0 && <ContinueButton disabled={busy} onUse={(deliver) => deliver(...files)} />}
          {files.length > 0 && (
            <button type="button" className="btn btn--primary" disabled={busy || (files.length > 1 && !wasmReady)}
              onClick={() => void download()}>{files.length > 1 ? '下載全部（ZIP）' : '下載 PDF'}</button>
          )}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
