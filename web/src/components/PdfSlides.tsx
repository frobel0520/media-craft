import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import type { SourcePage } from '../lib/pdf-blocks';
import { findParts } from '../lib/pdf-figures';
import { PDF_WORD_MAX_BYTES, PDF_WORD_MAX_PAGES } from '../lib/pdf-limits';
import { readSlides, type Slide } from '../lib/pdf-slides';
import { buildPptx, PPTX_TYPE, type SlideArt } from '../lib/pptx';
import { saveFile } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { FilePicker } from './FilePicker';
import { PageTurner } from './PdfPageStage';
import { SlideView, type SlideUrls } from './SlideView';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

/** 背景一點畫幾個像素：960 點寬的投影片是 1920 px。 */
const DENSITY = 2;

async function drawArt({ preview }: PdfSource, { page, photos, except, flat }: Slide, signal: AbortSignal): Promise<SlideArt> {
  const background = await preview.layer(page, { except, text: flat, density: DENSITY }, signal);
  const blobs: Blob[] = [];
  for (const { only, density, ...area } of photos) {
    const drawn = await preview.layer(page, { area, only, density: Math.min(4, Math.max(DENSITY, density)) }, signal);
    if ('blob' in drawn) blobs.push(drawn.blob);
  }
  return { background, photos: blobs };
}

/** 把 PDF 的每一頁做成可以修改的投影片。 */
export function PdfSlides() {
  const { source, loading, status: opened, error, openFile, setError, touch } = usePdfEditor({ fontNames: true });
  const [pages, setPages] = useState<SourcePage[] | null>(null);
  const [slides, setSlides] = useState<Slide[]>([]);
  const [movable, setMovable] = useState(true);
  const [page, setPage] = useState(0);
  const [urls, setUrls] = useState<SlideUrls | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState('');
  const work = useRef<AbortController | null>(null);
  /** 看過的那幾頁，下載時直接用。 */
  const drawn = useRef(new Map<Slide, SlideArt>());
  const slide = slides[page];
  useEffect(() => () => work.current?.abort(), []);

  async function artOf(from: PdfSource, wanted: Slide, signal: AbortSignal): Promise<SlideArt> {
    const art = drawn.current.get(wanted) ?? await drawArt(from, wanted, signal);
    drawn.current.set(wanted, art);
    return art;
  }

  // 只畫正在看的那一頁。
  useEffect(() => {
    setUrls(null);
    if (!slide || !source) return;
    const drawing = new AbortController();
    const made: string[] = [];
    const show = (blob: Blob) => {
      const url = URL.createObjectURL(blob);
      made.push(url);
      return url;
    };
    artOf(source, slide, drawing.signal).then(({ background, photos }) => {
      if (!drawing.signal.aborted) setUrls({ background: 'blob' in background ? { url: show(background.blob) } : background, photos: photos.map(show) });
    }).catch(() => { if (!drawing.signal.aborted) setError('這一頁畫不出來，檔案可能已損壞'); });
    return () => {
      drawing.abort();
      made.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [slide, source]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(task: (signal: AbortSignal) => Promise<void>, failed: string) {
    work.current?.abort();
    const controller = new AbortController();
    work.current = controller;
    setProgress(0);
    setError('');
    try {
      await task(controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorMessage(failure, failed));
    } finally {
      if (work.current === controller) setProgress(null);
    }
  }

  const read = (from: PdfSource) => run(async (signal) => {
    setPages(null);
    setSlides([]);
    setPage(0);
    drawn.current.clear();
    const { preview } = from;
    if (preview.pageCount > PDF_WORD_MAX_PAGES) throw new Error(`這份 PDF 有 ${preview.pageCount.toLocaleString()} 頁，一次最多轉 ${PDF_WORD_MAX_PAGES} 頁。可以先用「PDF 拆成多份」`);
    const sources: SourcePage[] = [];
    for (let at = 0; at < preview.pageCount; at++) {
      const [content, size, links] = [await preview.marks(at), await preview.size(at), await preview.links(at)];
      signal.throwIfAborted();
      sources.push({ content, size, links, parts: findParts(content, size, at) });
      setProgress(Math.round(((at + 1) / preview.pageCount) * 100));
    }
    setPages(sources);
    setSlides(readSlides(sources, { photos: movable }));
  }, '讀不出內容，檔案可能已損壞');

  function changeMovable(next: boolean) {
    setMovable(next);
    setNote('');
    touch();
    drawn.current.clear();
    setSlides(readSlides(pages!, { photos: next }));
  }

  async function download() {
    setSaving(true);
    setNote('');
    await run(async (signal) => {
      const blob = await buildPptx(slides, async (each, index) => {
        const art = await artOf(source!, each, signal);
        signal.throwIfAborted();
        setProgress(Math.round(((index + 1) / slides.length) * 95));
        return art;
      });
      signal.throwIfAborted();
      saveFile(new File([blob], source!.file.name.replace(/(\.pdf)?$/i, '.pptx'), { type: PPTX_TYPE }));
      setNote('已下載 PowerPoint 檔');
    }, '無法產生 PowerPoint 檔，請減少頁數再試');
    setSaving(false);
  }

  const busy = loading || saving || progress !== null;
  const count = source?.preview.pageCount ?? 0;
  const lost = slides.filter(({ flat }) => flat).length;
  const empty = slides.filter(({ texts, flat }) => !flat && !texts.length).length;
  const sizes = new Set(slides.map(({ size }) => `${Math.round(size.width)} ${Math.round(size.height)}`)).size;
  const status = loading ? '正在讀取 PDF…'
    : saving ? '正在產生 PowerPoint 檔…'
      : progress !== null ? `正在整理版面，共 ${count.toLocaleString()} 頁`
        : note || (slides.length ? `共 ${count.toLocaleString()} 張投影片，可以下載` : opened);

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF"
        limits={`最大 100 MB、${PDF_WORD_MAX_PAGES} 頁；掃描檔會變成圖片，不能改字`} maxBytes={PDF_WORD_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${count} 頁）` : undefined}
        onFiles={([file]) => void openFile(file, (preview) => {
          setNote('');
          void read({ file: file!, preview });
        })} />
      <section className="panel" aria-label="投影片的內容" aria-busy={progress !== null} hidden={!slide}>
        {slide && (
          <>
            {empty > 0 && <p className="alert alert--note">{empty === count ? '這份 PDF 沒有文字，可能是掃描或拍照做成的。每一張投影片會是一張圖片，不能改字。' : `有 ${empty} 頁沒有文字，會是一張圖片，不能改字。`}</p>}
            {lost > 0 && <p className="alert alert--note">{lost === count ? '這份 PDF ' : `有 ${lost} 頁`}沒有記下每個字是什麼，讀出來會是符號，所以改放整頁的圖片，不能改字。</p>}
            {sizes > 1 && <p className="alert alert--note">這份 PDF 的頁面有 {sizes} 種大小，投影片只能有一種，所以照最多頁用的大小，其他的縮放後放中間。</p>}
            {source?.preview.hasForm && <p className="alert alert--note">這份 PDF 有表單欄位，填在欄位裡的內容不會放進投影片。要保留的話，先用「PDF 固定表單與註解」。</p>}
            <SlideView slide={slide} urls={urls} />
            <PageTurner page={page} count={slides.length} unit="張" disabled={busy} onPage={setPage} />
            <p className="muted">文字變成文字方塊，可以直接改；色塊、線條與表格的框線在背景裡，不能單獨修改。字型和 PDF 不同時，字的寬度會有一點差別。</p>
            <label className="checkbox-row">
              <input type="checkbox" checked={movable} disabled={busy} onChange={(event) => changeMovable(event.currentTarget.checked)} />
              照片可以單獨移動或替換
            </label>
          </>
        )}
      </section>
      {source || loading ? (
        <ActionBar error={error} progress={progress} status={status}>
          <button type="button" className="btn btn--primary" disabled={busy || !slide} onClick={() => void download()}>下載 PowerPoint</button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
