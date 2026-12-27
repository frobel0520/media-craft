import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { formatName } from '../lib/image-encoders';
import { PDF_MAX_OUTPUT_PAGES, PDF_TO_IMAGE_MAX_BYTES } from '../lib/pdf-limits';
import { drawLong, LONG_MAX_SIDE, longImageName, planLong, type LongGap, type LongPage } from '../lib/pdf-long-image';
import type { PdfPreview } from '../lib/pdf-preview';
import { formatPdfPages } from '../lib/pdf-range';
import { LOOK, readMargins, type Margins } from '../lib/pdf-trim';
import { saveFile } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { PagePickGrid, PagePickTools, PageRangeField, usePagePick } from './PagePicker';
import type { PdfToImagesProps } from './PdfToImages';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

interface Output {
  file: File;
  url: string;
  width: number;
  height: number;
  pages: number[];
}

const WIDTHS = [
  { id: 720, label: '檔案較小（720 px）' }, { id: 1080, label: '手機閱讀（1,080 px）' }, { id: 1600, label: '文字更清楚（1,600 px）' },
];
const PER_IMAGE = [
  { id: 0, label: '全部接在一起' }, { id: 3, label: '最多 3 頁' }, { id: 5, label: '最多 5 頁' }, { id: 10, label: '最多 10 頁' },
];
const GAPS: ReadonlyArray<{ id: LongGap; label: string }> = [
  { id: 'line', label: '細線隔開' }, { id: 'space', label: '留一點空白' }, { id: 'none', label: '直接接起來' },
];
const START = { width: 1080, trim: true, perImage: 0, gap: 'line' as LongGap, type: 'image/jpeg' as 'image/jpeg' | 'image/png' };
const labelOf = <T,>(list: ReadonlyArray<{ id: T; label: string }>, wanted: T) => list.find(({ id }) => id === wanted)!.label;

/** 把好幾頁由上往下接成一張圖片。 */
export function PdfLongImage({ wasmReady, buildZip }: PdfToImagesProps) {
  const { source, loading, status: opened, error: openError, openFile, setError, touch } = usePdfEditor();
  const [options, setOptions] = useState(START);
  const [outputs, setOutputs] = useState<Output[]>([]);
  const [status, setStatus] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [zipping, setZipping] = useState(false);
  /** 每次開檔加一；同一個檔案重新開啟，縮圖也要重畫。 */
  const [fileId, setFileId] = useState(0);
  const urls = useRef<string[]>([]);
  const work = useRef<AbortController | null>(null);
  /** 每一頁的白邊找過一次就記住。 */
  const looked = useRef<{ preview: PdfPreview; margins: Map<number, Margins | null> } | null>(null);
  const running = progress !== null;
  const busy = loading || running || zipping;

  function clear() {
    for (const url of urls.current.splice(0)) URL.revokeObjectURL(url);
  }
  useEffect(() => () => {
    work.current?.abort();
    clear();
  }, []);

  function reset() {
    clear();
    setOutputs([]);
    setStatus('');
    touch();
  }

  const pick = usePagePick(source?.preview.pageCount ?? 0, PDF_MAX_OUTPUT_PAGES, reset);
  const { selected } = pick;

  function change(patch: Partial<typeof START>) {
    setOptions({ ...options, ...patch });
    reset();
  }

  async function join({ file, preview }: PdfSource) {
    const controller = new AbortController();
    const { signal } = controller;
    work.current = controller;
    reset();
    pick.finishTyping();
    setProgress(0);
    const { trim, type } = options;
    try {
      if (looked.current?.preview !== preview) looked.current = { preview, margins: new Map() };
      const { margins } = looked.current;
      const pages: LongPage[] = [];
      for (const [index, page] of selected.entries()) {
        signal.throwIfAborted();
        if (trim && !margins.has(page)) {
          setStatus(`正在找白邊 ${index + 1}／${selected.length} 頁`);
          const { blob, scale } = await preview.image(page, LOOK, signal);
          margins.set(page, await readMargins(blob, scale));
        }
        pages.push({ page, size: await preview.size(page), margins: trim ? margins.get(page) : undefined });
        setProgress(Math.round(((index + 1) / selected.length) * 20));
      }
      const images = planLong(pages, options);
      const total = images.reduce((sum, { parts }) => sum + parts.length, 0);
      let done = 0;
      const made: Output[] = [];
      for (const [index, image] of images.entries()) {
        const blob = await drawLong(image, { type, quality: 0.9, line: options.gap === 'line' }, (page, dpi) => {
          setStatus(`正在接 ${done + 1}／${total} 頁，切到別的分頁會暫停`);
          return preview.image(page, { type: 'image/png', dpi, quality: 1 }, signal);
        }, () => setProgress(20 + Math.round((++done / total) * 80)));
        signal.throwIfAborted();
        const url = URL.createObjectURL(blob);
        urls.current.push(url);
        made.push({
          file: new File([blob], longImageName(file.name, index, images.length, type), { type: blob.type }), url,
          width: image.width, height: image.height, pages: image.parts.map(({ page }) => page),
        });
        setOutputs([...made]);
      }
      const size = formatBytes(made.reduce((sum, output) => sum + output.file.size, 0));
      const blank = selected.length - total;
      setStatus([
        made.length > 1 ? `完成，接成 ${made.length} 張，合計 ${size}` : `完成，${made[0]!.width.toLocaleString()} × ${made[0]!.height.toLocaleString()} px，${size}`,
        ...(blank ? [`略過 ${blank} 頁空白頁`] : []),
        ...(images.some(({ reduced }) => reduced) ? ['有的頁面太長，已縮小'] : []),
      ].join('；'));
    } catch (failure) {
      if (signal.aborted) {
        reset();
        setStatus('已取消');
      } else setError(errorMessage(failure, '無法接成長圖，請降低寬度或減少頁數再試'));
    } finally {
      setProgress(null);
    }
  }

  async function download() {
    if (outputs.length === 1) return saveFile(outputs[0]!.file);
    setZipping(true);
    try {
      const zip = await buildZip(await Promise.all(outputs.map(async ({ file }) => ({ name: file.name, buffer: await file.arrayBuffer() }))));
      saveFile(new File([zip], longImageName(source!.file.name, 0, 1, options.type).replace(/\.\w+$/, '.zip'), { type: 'application/zip' }));
    } catch {
      setError('無法打包 ZIP，請逐張下載');
    } finally {
      setZipping(false);
    }
  }

  const finished = !running && outputs.length > 0;
  const extra = [labelOf(PER_IMAGE, options.perImage), labelOf(GAPS, options.gap), formatName(options.type)].join('、');

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF"
        limits={`最大 100 MB，一次最多接 ${PDF_MAX_OUTPUT_PAGES} 頁；不支援加密檔案`} maxBytes={PDF_TO_IMAGE_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${source.preview.pageCount} 頁）` : undefined}
        onFiles={([file]) => void openFile(file, ({ pageCount }) => {
          setFileId((id) => id + 1);
          pick.start(pageCount, true);
        })} />
      {outputs.length > 0 && (
        <section className="panel" aria-label="接好的長圖">
          <ul className={`long-images ${outputs.length > 1 ? 'long-images--many' : ''}`}>
            {outputs.map(({ file, url, width, height, pages }) => (
              <li key={url} className="long-image">
                <div className="long-image__frame" tabIndex={0} role="region" aria-label={`${file.name} 的預覽，可以上下捲動`}>
                  <img src={url} width={width} height={height} alt={`第 ${formatPdfPages(pages)} 頁`} />
                </div>
                {outputs.length > 1 && (
                  <div className="long-image__info">
                    <p className="pdf-page__name">
                      <span>第 {formatPdfPages(pages)} 頁</span>
                      <span>{width.toLocaleString()} × {height.toLocaleString()} px，{formatBytes(file.size)}</span>
                    </p>
                    <button type="button" className="btn btn--secondary" aria-label={`下載 ${file.name}`} onClick={() => saveFile(file)}>下載</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="panel" aria-label="PDF 轉長圖" aria-busy={busy} hidden={!source}>
        {source && (
          <>
            <div className="field-grid">
              <label className="field">
                <span className="field__label">圖片寬度</span>
                <select className="field__input" value={options.width} disabled={busy} onChange={(event) => change({ width: Number(event.currentTarget.value) })}>
                  {WIDTHS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
              <PageRangeField label="要接的頁碼" pick={pick} disabled={busy} />
            </div>
            <label className="checkbox-row">
              <input type="checkbox" checked={options.trim} disabled={busy} onChange={(event) => change({ trim: event.currentTarget.checked })} />
              裁掉四周的白邊，手機上字比較大
            </label>
            <Fold title="其他設定" value={extra}>
              <div className="field-grid">
                <label className="field">
                  <span className="field__label">一張接幾頁</span>
                  <select className="field__input" value={options.perImage} disabled={busy} onChange={(event) => change({ perImage: Number(event.currentTarget.value) })}>
                    {PER_IMAGE.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                  </select>
                  <span className="field__hint">太長的圖片有些手機打不開，超過 {LONG_MAX_SIDE.toLocaleString()} px 會自動分成好幾張。</span>
                </label>
                <label className="field">
                  <span className="field__label">頁面之間</span>
                  <select className="field__input" value={options.gap} disabled={busy} onChange={(event) => change({ gap: event.currentTarget.value as LongGap })}>
                    {GAPS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">輸出格式</span>
                  <select className="field__input" value={options.type} disabled={busy} onChange={(event) => change({ type: event.currentTarget.value as typeof START.type })}>
                    <option value="image/jpeg">JPEG（檔案較小）</option>
                    <option value="image/png">PNG（文字最清楚）</option>
                  </select>
                </label>
              </div>
            </Fold>
            <PagePickTools pick={pick} disabled={busy} />
            <PagePickGrid key={fileId} name={source.file.name} preview={source.preview} pick={pick} disabled={busy}
              onFull={() => setError(`一次最多接 ${PDF_MAX_OUTPUT_PAGES} 頁`)} />
          </>
        )}
      </section>
      {source || loading ? (
        <ActionBar error={openError} progress={progress}
          status={loading ? '正在讀取 PDF…' : zipping ? '正在打包 ZIP…' : status || opened || `已選 ${selected.length} 頁`}>
          {running && <button type="button" className="btn btn--secondary" onClick={() => work.current?.abort()}>取消</button>}
          {source && !finished && (
            <button type="button" className="btn btn--primary" disabled={busy || !selected.length || Boolean(pick.error)} onClick={() => void join(source)}>接成長圖</button>
          )}
          {finished && <ContinueButton disabled={busy} onUse={(deliver) => deliver(...outputs.map(({ file }) => file))} />}
          {finished && (
            <button type="button" className="btn btn--primary" disabled={busy || (outputs.length > 1 && !wasmReady)}
              onClick={() => void download()}>{outputs.length > 1 ? '下載全部（ZIP）' : `下載 ${formatName(options.type)}`}</button>
          )}
        </ActionBar>
      ) : openError && <p role="alert" className="alert alert--error">{openError}</p>}
    </>
  );
}
