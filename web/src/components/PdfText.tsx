import { useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import { PDF_TEXT_MAX_BYTES, PDF_TEXT_MAX_PAGES } from '../lib/pdf-limits';
import { formatPdfPages } from '../lib/pdf-range';
import { looksGarbled, readPage, textName, toText, type PageText, type TextOptions } from '../lib/pdf-text';
import { saveFile } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { PagePickGrid, PagePickTools, PageRangeField, usePagePick } from './PagePicker';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

/** 太長的文字會讓畫面卡住，預覽只放前面這些字。 */
const PREVIEW_LETTERS = 200_000;

const START: TextOptions = { join: true, trim: false, mark: false };

/** 取出 PDF 裡的文字；整份讀過一次，改設定時不用重讀。 */
export function PdfText() {
  const { source, loading, status: opened, error, openFile, setError, touch } = usePdfEditor();
  const [options, setOptions] = useState(START);
  const [pages, setPages] = useState<PageText[] | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [note, setNote] = useState('');
  /** 每次開檔加一；同一個檔案重新開啟，縮圖也要重畫。 */
  const [fileId, setFileId] = useState(0);
  const work = useRef<AbortController | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => () => work.current?.abort(), []);

  const pick = usePagePick(source?.preview.pageCount ?? 0, PDF_TEXT_MAX_PAGES, () => {
    setNote('');
    touch();
  });
  const { selected } = pick;

  async function read({ preview }: PdfSource) {
    work.current?.abort();
    const controller = new AbortController();
    work.current = controller;
    setPages(null);
    setProgress(0);
    try {
      const found: PageText[] = [];
      const count = Math.min(preview.pageCount, PDF_TEXT_MAX_PAGES);
      for (let page = 0; page < count; page++) {
        found.push(readPage(await preview.pieces(page), await preview.size(page)));
        if (controller.signal.aborted) return;
        setProgress(Math.round(((page + 1) / count) * 100));
      }
      setPages(found);
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorMessage(failure, '讀不出文字，檔案可能已損壞'));
    } finally {
      if (!controller.signal.aborted) setProgress(null);
    }
  }

  const text = useMemo(() => (
    pages ? toText(selected.map((page) => pages[page]!), selected.map((page) => page + 1), options) : ''
  ), [pages, selected, options]);
  const letters = useMemo(() => text.replace(/\s/g, '').length, [text]);
  const empty = pages ? selected.filter((page) => !pages[page]!.lines.length) : [];
  const garbled = useMemo(() => new Set(pages?.flatMap((page, index) => (looksGarbled(page) ? [index] : []))), [pages]);
  const unreadable = selected.filter((page) => garbled.has(page));
  const scanned = pages !== null && selected.length > 0 && empty.length === selected.length;

  function change(patch: Partial<TextOptions>) {
    setOptions({ ...options, ...patch });
    setNote('');
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setNote(`已複製 ${letters.toLocaleString()} 字`);
    } catch {
      area.current?.select();
      setNote('瀏覽器不允許複製，已經選好文字，請按 Ctrl+C 或 ⌘C');
    }
  }

  const extra = [options.join ? '接好句子' : '保留換行', ...(options.trim ? ['去掉頁首頁尾'] : []), ...(options.mark ? ['標上頁碼'] : [])].join('、');
  const status = loading ? '正在讀取 PDF…'
    : progress !== null ? `正在讀取文字，共 ${source!.preview.pageCount.toLocaleString()} 頁`
    : note || (scanned ? '沒有可以取出的文字' : [opened, `${selected.length.toLocaleString()} 頁，${letters.toLocaleString()} 字`].filter(Boolean).join('；'));

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF"
        limits={`最大 200 MB、${PDF_TEXT_MAX_PAGES.toLocaleString()} 頁；掃描檔沒有文字，不能取出`} maxBytes={PDF_TEXT_MAX_BYTES}
        disabled={loading} current={source ? `${source.file.name}（${source.preview.pageCount} 頁）` : undefined}
        onFiles={([file]) => void openFile(file, (preview) => {
          setFileId((id) => id + 1);
          setNote('');
          pick.start(preview.pageCount, true);
          void read({ file: file!, preview });
        })} />
      <section className="panel" aria-label="PDF 轉文字" aria-busy={progress !== null} hidden={!source}>
        {source && (
          <>
            {scanned ? (
              <p className="alert alert--note">{selected.length === pages.length ? '這份 PDF ' : '選到的頁面'}沒有文字，可能是掃描或拍照做成的，每一頁都是一張圖片。目前不能辨識圖片裡的字。</p>
            ) : (
              <label className="field">
                <span className="field__label">取出的文字</span>
                <textarea ref={area} className="field__input pdf-text" readOnly rows={14} value={text.slice(0, PREVIEW_LETTERS)} placeholder={pages ? '' : '正在讀取…'} />
                {text.length > PREVIEW_LETTERS && <span className="field__hint">這裡只顯示前 {PREVIEW_LETTERS.toLocaleString()} 字，複製和下載的是全部。</span>}
              </label>
            )}
            {empty.length > 0 && !scanned && <p className="field__hint">第 {formatPdfPages(empty)} 頁沒有文字，可能是圖片或空白頁。</p>}
            {unreadable.length > 0 && (
              <p className="alert alert--note">第 {formatPdfPages(unreadable)} 頁取出來大多是符號，因為這份 PDF 沒有記下每個字是什麼。用其他軟體複製也會一樣。</p>
            )}
            <div className="field-grid">
              <PageRangeField label="要取出的頁碼" pick={pick} disabled={loading} />
            </div>
            <Fold title="其他調整" value={extra}>
              <label className="checkbox-row">
                <input type="checkbox" checked={options.join} onChange={(event) => change({ join: event.currentTarget.checked })} />
                接好被換行切斷的句子
              </label>
              <label className="checkbox-row">
                <input type="checkbox" checked={options.trim} onChange={(event) => change({ trim: event.currentTarget.checked })} />
                去掉每頁重複的頁首、頁尾與頁碼
              </label>
              <label className="checkbox-row">
                <input type="checkbox" checked={options.mark} onChange={(event) => change({ mark: event.currentTarget.checked })} />
                在每一頁前面標上「第幾頁」
              </label>
            </Fold>
            <PagePickTools pick={pick} disabled={loading} />
            <PagePickGrid key={fileId} name={source.file.name} preview={source.preview} pick={pick} disabled={loading}
              onFull={() => setError(`一次最多取出 ${PDF_TEXT_MAX_PAGES.toLocaleString()} 頁`)} />
          </>
        )}
      </section>
      {source || loading ? (
        <ActionBar error={error} progress={progress} status={status}>
          <button type="button" className="btn btn--secondary" disabled={!text} onClick={() => void copy()}>複製文字</button>
          <button type="button" className="btn btn--primary" disabled={!text}
            onClick={() => saveFile(new File([text], textName(source!.file.name), { type: 'text/plain' }))}>下載 TXT</button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
