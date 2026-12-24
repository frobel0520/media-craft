import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { formatName } from '../lib/image-encoders';
import { PDF_MAX_OUTPUT_PAGES, PDF_TO_IMAGE_MAX_BYTES, PDF_TO_IMAGE_MAX_OUTPUT_BYTES } from '../lib/pdf-limits';
import { pageImageName, type PageImage, type PageImageOptions } from '../lib/pdf-page-image';
import type { PdfPreview } from '../lib/pdf-preview';
import { formatPdfPages, parsePdfPages } from '../lib/pdf-range';
import { saveFile } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { LazyThumbnail } from './SortableCards';

export interface PdfToImagesProps {
  wasmReady: boolean;
  buildZip: (files: Array<{ name: string; buffer: ArrayBuffer }>) => Promise<ArrayBuffer>;
}

type Source = { id: number; file: File; preview: PdfPreview };
type Output = PageImage & { name: string };

const RESOLUTIONS = [
  { dpi: 96, label: '螢幕瀏覽（96 dpi）', a4: '794 × 1,123' },
  { dpi: 150, label: '一般（150 dpi）', a4: '1,240 × 1,754' },
  { dpi: 300, label: '列印（300 dpi）', a4: '2,480 × 3,508' },
];

const toFile = ({ blob, name }: { blob: Blob; name: string }) => new File([blob], name, { type: blob.type });

const allPages = (count: number) => Array.from({ length: Math.min(count, PDF_MAX_OUTPUT_PAGES) }, (_, page) => page);

/** 把選取的頁面各存成一張圖片。 */
export function PdfToImages({ wasmReady, buildZip }: PdfToImagesProps) {
  const [source, setSource] = useState<Source | null>(null);
  /** 由小到大。 */
  const [selected, setSelected] = useState<number[]>([]);
  /** 正在輸入的頁碼；沒有在輸入時顯示 `selected`。 */
  const [draft, setDraft] = useState<string | null>(null);
  const [options, setOptions] = useState<PageImageOptions>({ type: 'image/jpeg', dpi: 150, quality: 0.9 });
  const [outputs, setOutputs] = useState<ReadonlyMap<number, Output>>(new Map());
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [running, setRunning] = useState<AbortController | null>(null);
  const [zipping, setZipping] = useState(false);
  const nextId = useRef(0);
  const open = useRef<PdfPreview | null>(null);
  const work = useRef<AbortController | null>(null);
  const pageCount = source?.preview.pageCount ?? 0;
  const busy = loading || running !== null || zipping;

  useEffect(() => () => {
    work.current?.abort();
    open.current?.close();
  }, []);

  let draftError = '';
  if (draft !== null) {
    try {
      parsePdfPages(draft, pageCount, PDF_MAX_OUTPUT_PAGES);
    } catch (failure) {
      draftError = (failure as Error).message;
    }
  }

  function reset() {
    setOutputs(new Map());
    setStatus('');
    setError('');
  }

  function select(pages: number[]) {
    setSelected([...pages].sort((a, b) => a - b));
    reset();
  }

  function type(text: string) {
    setDraft(text);
    try {
      select(parsePdfPages(text, pageCount, PDF_MAX_OUTPUT_PAGES));
    } catch {
      // 還沒輸入完；欄位下方會說明格式。
    }
  }

  function toggle(page: number) {
    setDraft(null);
    if (selected.includes(page)) select(selected.filter((item) => item !== page));
    else if (selected.length < PDF_MAX_OUTPUT_PAGES) select([...selected, page]);
    else setError(`一次最多轉 ${PDF_MAX_OUTPUT_PAGES} 頁`);
  }

  function change(patch: Partial<PageImageOptions>) {
    setOptions((current) => ({ ...current, ...patch }));
    reset();
  }

  async function openFile(file: File) {
    setLoading(true);
    setError('');
    try {
      const { openPdfPreview } = await import('../lib/pdf-preview');
      const preview = await openPdfPreview(file, true);
      open.current?.close();
      open.current = preview;
      setSource({ id: ++nextId.current, file, preview });
      setDraft(null);
      select(allPages(preview.pageCount));
    } catch (failure) {
      setError(errorMessage(failure, '無法讀取 PDF，請重試'));
    } finally {
      setLoading(false);
    }
  }

  async function convert({ file, preview }: Source) {
    const controller = new AbortController();
    work.current = controller;
    reset();
    setDraft(null);
    setRunning(controller);
    const done = new Map<number, Output>();
    const failed: number[] = [];
    let bytes = 0;
    let stopped = '';
    const problems: string[] = [];
    for (const [index, page] of selected.entries()) {
      setProgress(Math.round((index / selected.length) * 100));
      setStatus(`正在轉換 ${index + 1}／${selected.length} 頁，切到別的分頁會暫停`);
      try {
        const image = await preview.image(page, options, controller.signal);
        done.set(page, { ...image, name: pageImageName(file.name, page, pageCount, options.type) });
        setOutputs(new Map(done));
        bytes += image.blob.size;
      } catch {
        if (controller.signal.aborted) {
          stopped = '已取消，';
          break;
        }
        failed.push(page);
      }
      if (bytes > PDF_TO_IMAGE_MAX_OUTPUT_BYTES && index + 1 < selected.length) {
        problems.push(`圖片合計超過 ${formatBytes(PDF_TO_IMAGE_MAX_OUTPUT_BYTES)}，先停在第 ${page + 1} 頁。請下載後再轉其餘頁面，或降低解析度`);
        break;
      }
    }
    if (failed.length) problems.push(`第 ${formatPdfPages(failed)} 頁無法轉換，請降低解析度再試`);
    setError(problems.join('。'));
    const reduced = [...done.values()].filter((output) => output.reduced).length;
    setStatus(`${stopped}完成 ${done.size} 頁，合計 ${formatBytes(bytes)}`
      + (reduced ? `。其中 ${reduced} 頁超過單張 1,600 萬像素，已縮小` : ''));
    setRunning(null);
  }

  async function download() {
    const files = [...outputs.values()];
    if (files.length === 1) {
      saveFile(toFile(files[0]));
      return;
    }
    setZipping(true);
    try {
      const zip = await buildZip(await Promise.all(files.map(async ({ name, blob }) => ({ name, buffer: await blob.arrayBuffer() }))));
      saveFile(new File([zip], pageImageName(source!.file.name, 0, 1, options.type).replace(/\.\w+$/, '-images.zip'), { type: 'application/zip' }));
    } catch {
      setError('無法打包 ZIP，請減少頁數再試，或逐頁下載');
    } finally {
      setZipping(false);
    }
  }

  const finished = !running && outputs.size > 0;
  const everything = selected.length === allPages(pageCount).length;
  const resolution = RESOLUTIONS.find(({ dpi }) => dpi === options.dpi)!;

  return (
    <>
      <FilePicker what="PDF" accept=".pdf,application/pdf" formats="PDF"
        limits={`最大 100 MB，一次最多轉 ${PDF_MAX_OUTPUT_PAGES} 頁；不支援加密檔案`} maxBytes={PDF_TO_IMAGE_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${pageCount} 頁）` : undefined}
        onFiles={([file]) => void openFile(file)} />
      <section className="panel" aria-label="PDF 轉圖片" aria-busy={busy} hidden={!source}>
        {source && (
          <>
            <div className="field-grid">
              <label className="field">
                <span className="field__label">輸出格式</span>
                <select className="field__input" value={options.type} disabled={busy}
                  onChange={(event) => change({ type: event.currentTarget.value as PageImageOptions['type'] })}>
                  <option value="image/jpeg">JPEG（檔案較小）</option>
                  <option value="image/png">PNG（文字最清楚）</option>
                </select>
              </label>
              <label className="field">
                <span className="field__label">解析度</span>
                <select className="field__input" value={options.dpi} disabled={busy}
                  onChange={(event) => change({ dpi: Number(event.currentTarget.value) })}>
                  {RESOLUTIONS.map(({ dpi, label }) => <option key={dpi} value={dpi}>{label}</option>)}
                </select>
                <span className="field__hint">A4 約 {resolution.a4} px</span>
              </label>
              {options.type === 'image/jpeg' && (
                <label className="field">
                  <span className="field__label">品質：{Math.round(options.quality * 100)}%</span>
                  <input type="range" min={50} max={100} step={5} value={Math.round(options.quality * 100)} disabled={busy}
                    onChange={(event) => change({ quality: Number(event.currentTarget.value) / 100 })} />
                </label>
              )}
              <label className="field">
                <span className="field__label">要轉的頁碼</span>
                <input className="field__input" value={draft ?? formatPdfPages(selected)} placeholder="例如 1,3-5" maxLength={4096}
                  disabled={busy} aria-invalid={Boolean(draftError)} onChange={(event) => type(event.currentTarget.value)}
                  onBlur={() => { if (!draftError) setDraft(null); }} />
                <span className="field__hint">{draftError || '也可以直接點下面的縮圖'}</span>
              </label>
            </div>
            <div className="list-tools">
              <strong>已選 {selected.length}／{pageCount} 頁</strong>
              <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => {
                setDraft(null);
                select(everything ? [] : allPages(pageCount));
              }}>{everything ? '取消全選' : '全選'}</button>
            </div>
          </>
        )}
        {source && (
          <ul key={source.id} className="pdf-pages" aria-label="PDF 頁面">
            {Array.from({ length: pageCount }, (_, page) => {
              const output = outputs.get(page);
              return (
                <li key={page} className={`pdf-page ${selected.includes(page) ? 'pdf-page--picked' : ''}`}>
                  <label className="pdf-page__pick">
                    <span className="pdf-page__thumb">
                      <LazyThumbnail name={`${source.file.name} 第 ${page + 1} 頁`}
                        load={(isWanted) => source.preview.thumbnail(page, isWanted)} />
                    </span>
                    <span>
                      <input type="checkbox" aria-label={`第 ${page + 1} 頁`} checked={selected.includes(page)} disabled={busy}
                        onChange={() => toggle(page)} />
                      第 {page + 1} 頁
                    </span>
                  </label>
                  {output && (
                    <>
                      <span className="pdf-page__name">
                        <span>{output.width.toLocaleString()} × {output.height.toLocaleString()} px</span>
                        <span>{formatBytes(output.blob.size)}</span>
                      </span>
                      {outputs.size > 1 && <button type="button" className="btn btn--secondary" aria-label={`下載第 ${page + 1} 頁`}
                        onClick={() => saveFile(toFile(output))}>下載</button>}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {source || loading ? (
        <ActionBar error={error} progress={running && progress}
          status={loading ? '正在讀取 PDF…' : zipping ? '正在打包 ZIP…' : status || `已選 ${selected.length} 頁`}>
          {source && (
            <button type="button" className={`btn ${finished ? 'btn--secondary' : 'btn--primary'}`} disabled={busy || !selected.length || Boolean(draftError)}
              onClick={() => void convert(source)}>轉成 {formatName(options.type)}</button>
          )}
          {running && <button type="button" className="btn btn--secondary" onClick={() => running.abort()}>取消</button>}
          {finished && <ContinueButton disabled={busy} onUse={(deliver) => deliver(...[...outputs.values()].map(toFile))} />}
          {finished && (
            <button type="button" className="btn btn--primary" disabled={busy || (outputs.size > 1 && !wasmReady)}
              onClick={() => void download()}>{outputs.size > 1 ? '下載全部（ZIP）' : `下載 ${formatName(options.type)}`}</button>
          )}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
