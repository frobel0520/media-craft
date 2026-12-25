import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { formatName } from '../lib/image-encoders';
import { createThumbnail } from '../lib/image-thumbnail';
import { PDF_TO_IMAGE_MAX_BYTES, PDF_TO_IMAGE_MAX_OUTPUT_BYTES, type PdfPicturesRequest, type PdfPicturesResponse } from '../lib/pdf-limits';
import { isTiny, pictureNames, type FoundPictures } from '../lib/pdf-picture-list';
import type { PdfPreview } from '../lib/pdf-preview';
import { saveFile } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import type { PdfToImagesProps } from './PdfToImages';
import { LazyThumbnail } from './SortableCards';

interface Picture { id: number; file: File; page: number; width: number; height: number; reduced: boolean }
interface Taken { source: File; pictures: Picture[]; notes: string }

/** 在背景讀 PDF，找出所有圖片。 */
function readPictures(file: File, signal: AbortSignal, onProgress: (percent: number) => void) {
  return new Promise<FoundPictures>((resolve, reject) => {
    const worker = new Worker(new URL('../workers/pdf.worker.ts', import.meta.url), { type: 'module' });
    const finish = (settle: () => void) => {
      signal.removeEventListener('abort', cancel);
      worker.terminate();
      settle();
    };
    const cancel = () => finish(() => reject(signal.reason));
    signal.addEventListener('abort', cancel);
    worker.onmessage = ({ data }: MessageEvent<PdfPicturesResponse>) => {
      if (data.ok === null) onProgress(data.total ? (100 * data.done) / data.total : 0);
      else if (data.ok) finish(() => resolve(data));
      else finish(() => reject(new Error(data.error)));
    };
    worker.onerror = worker.onmessageerror = () => finish(() => reject(new Error('無法取出圖片，檔案可能太大或已損壞')));
    worker.postMessage({ type: 'pictures', file } satisfies PdfPicturesRequest);
  });
}

/** 高解析度的圖片先試原本的大小，裝置記憶體不夠時才縮小。 */
async function decode(sheets: PdfPreview, sheet: number, clear: boolean, signal: AbortSignal) {
  const options = { type: 'image/png', dpi: 72, quality: 1, clear } as const;
  try {
    return await sheets.image(sheet, { ...options, large: true }, signal);
  } catch (failure) {
    if (signal.aborted) throw failure;
    return sheets.image(sheet, options, signal);
  }
}

/** 取出 PDF 裡原本的圖片，不是整頁的截圖。 */
export function PdfPictures({ wasmReady, buildZip }: PdfToImagesProps) {
  const [taken, setTaken] = useState<Taken | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  /** 0–100；沒有在處理時是 null。 */
  const [progress, setProgress] = useState<number | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [zipping, setZipping] = useState(false);
  const work = useRef<AbortController | null>(null);
  const nextId = useRef(0);
  const working = progress !== null;
  const busy = working || zipping;

  useEffect(() => () => work.current?.abort(), []);

  async function openFile(source: File) {
    const controller = work.current = new AbortController();
    const { signal } = controller;
    let sheets: PdfPreview | null = null;
    setProgress(0);
    setStatus('正在找圖片…');
    setError('');
    try {
      const found = await readPictures(source, signal, setProgress);
      if (!found.pictures.length) throw new Error(`${source.name} 裡沒有圖片。圖表可能是用線條畫的，可以改用「PDF 轉圖片」把整頁存下來`);
      const names = pictureNames(source.name, found.pictures.map(({ page, source: from }) => ({ page, type: typeof from === 'number' ? 'image/png' : 'image/jpeg' })), found.pageCount);
      if (found.sheets) {
        const { openPdfPreview } = await import('../lib/pdf-preview');
        sheets = await openPdfPreview(new File([found.sheets], source.name));
      }
      const pictures: Picture[] = [];
      const notes: string[] = [];
      let failed = 0;
      let bytes = 0;
      for (const [index, { page, width, height, source: from, clear }] of found.pictures.entries()) {
        signal.throwIfAborted();
        if (bytes > PDF_TO_IMAGE_MAX_OUTPUT_BYTES) {
          notes.push(`圖片合計超過 ${formatBytes(PDF_TO_IMAGE_MAX_OUTPUT_BYTES)}，只取出前 ${index} 張`);
          break;
        }
        setProgress(Math.round((100 * index) / found.pictures.length));
        setStatus(`正在取出第 ${index + 1}／${found.pictures.length} 張…`);
        try {
          const picture = typeof from === 'number'
            ? await decode(sheets!, from, clear, signal)
            : { blob: new Blob([from], { type: 'image/jpeg' }), width, height, reduced: false };
          const file = new File([picture.blob], names[index], { type: picture.blob.type });
          pictures.push({ id: ++nextId.current, file, page, width: picture.width, height: picture.height, reduced: picture.reduced });
          bytes += file.size;
        } catch (failure) {
          if (signal.aborted) throw failure;
          failed++;
        }
      }
      if (failed) notes.push(`${failed} 張無法取出`);
      if (!pictures.length) throw new Error(`${source.name} 裡的圖片無法取出，可以改用「PDF 轉圖片」把整頁存下來`);
      const reduced = pictures.filter((picture) => picture.reduced).length;
      if (reduced) notes.push(`${reduced} 張太大，已縮小`);
      const useful = pictures.filter((picture) => !isTiny(picture));
      const chosen = useful.length ? useful : pictures;
      if (chosen.length < pictures.length) notes.push(`${pictures.length - chosen.length} 張很小的圖示沒有勾選`);
      setTaken({ source, pictures, notes: notes.join('；') });
      setPicked(new Set(chosen.map(({ id }) => id)));
      setStatus('');
    } catch (failure) {
      if (signal.aborted) setStatus('已取消');
      else {
        setStatus('');
        setError(errorMessage(failure, '無法取出圖片，請重試'));
      }
    } finally {
      sheets?.close();
      if (work.current === controller) setProgress(null);
    }
  }

  const pictures = taken?.pictures ?? [];
  const chosen = pictures.filter(({ id }) => picked.has(id));
  const everything = chosen.length === pictures.length;

  function pick(ids: Iterable<number>) {
    setPicked(new Set(ids));
    setStatus('');
    setError('');
  }

  async function download() {
    if (chosen.length === 1) {
      saveFile(chosen[0].file);
      setStatus('已下載 1 張圖片');
      return;
    }
    setZipping(true);
    setError('');
    try {
      const zip = await buildZip(await Promise.all(chosen.map(async ({ file }) => ({ name: file.name, buffer: await file.arrayBuffer() }))));
      saveFile(new File([zip], taken!.source.name.replace(/(\.pdf)?$/i, '-pictures.zip'), { type: 'application/zip' }));
      setStatus(`已下載 ${chosen.length} 張圖片`);
    } catch {
      setError('無法打包 ZIP，請少選幾張再試，或逐張下載');
    } finally {
      setZipping(false);
    }
  }

  const size = chosen.reduce((sum, { file }) => sum + file.size, 0);
  return (
    <>
      <FilePicker what="PDF" accept=".pdf,application/pdf" formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_TO_IMAGE_MAX_BYTES}
        disabled={busy} current={taken ? `${taken.source.name}（${pictures.length} 張圖片）` : undefined}
        onFiles={([file]) => void openFile(file)} />
      {taken && (
        <section className="panel" aria-label="PDF 裡的圖片" aria-busy={busy}>
          <div className="list-tools">
            <strong>已選 {chosen.length}／{pictures.length} 張</strong>
            <button type="button" className="btn btn--secondary" disabled={busy}
              onClick={() => pick(everything ? [] : pictures.map(({ id }) => id))}>{everything ? '取消全選' : '全選'}</button>
          </div>
          {taken.notes && <p className="field__hint">{taken.notes}。</p>}
          <p className="field__hint">JPEG 是放進 PDF 的原檔，畫質不變，可能帶有拍攝地點等資訊；其他格式存成 PNG。</p>
          <ul className="pdf-pages" aria-label="圖片">
            {pictures.map(({ id, file, page, width, height }) => (
              <li key={id} className={`pdf-page ${picked.has(id) ? 'pdf-page--picked' : ''}`}>
                <label className="pdf-page__pick">
                  <span className="pdf-page__thumb pdf-page__thumb--clear">
                    <Thumbnail file={file} />
                  </span>
                  <span>
                    <input type="checkbox" aria-label={file.name} checked={picked.has(id)} disabled={busy} onChange={() => {
                      pick(picked.has(id) ? [...picked].filter((other) => other !== id) : [...picked, id]);
                    }} />
                    第 {page + 1} 頁
                  </span>
                </label>
                <span className="pdf-page__name">
                  <span>{width.toLocaleString()} × {height.toLocaleString()} px</span>
                  <span>{formatName(file.type)} · {formatBytes(file.size)}</span>
                </span>
                {pictures.length > 1 && <button type="button" className="btn btn--secondary" disabled={busy} aria-label={`下載 ${file.name}`}
                  onClick={() => saveFile(file)}>下載</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {taken || working ? (
        <ActionBar error={error} progress={progress} status={zipping ? '正在打包 ZIP…' : status || `已選 ${chosen.length} 張，合計 ${formatBytes(size)}`}>
          {working && <button type="button" className="btn btn--secondary" onClick={() => work.current?.abort()}>取消</button>}
          {taken && chosen.length > 0 && <ContinueButton disabled={busy} onUse={(deliver) => deliver(...chosen.map(({ file }) => file))} />}
          {taken && (
            <button type="button" className="btn btn--primary" disabled={busy || !chosen.length || (chosen.length > 1 && !wasmReady)}
              onClick={() => void download()}>{chosen.length > 1 ? `下載 ${chosen.length} 張（ZIP）` : chosen.length ? `下載 ${formatName(chosen[0].file.type)}` : '下載'}</button>
          )}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}

/** 縮圖的網址用完要釋放。 */
function Thumbnail({ file }: { file: File }) {
  const url = useRef<string | null>(null);
  useEffect(() => () => { if (url.current) URL.revokeObjectURL(url.current); }, []);
  return <LazyThumbnail name={file.name} load={async (isWanted) => {
    url.current = await createThumbnail(file, isWanted);
    return url.current;
  }} />;
}
