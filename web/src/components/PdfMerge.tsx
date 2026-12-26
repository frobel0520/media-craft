import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { matchesAccept, PHOTO_ACCEPT, PHOTO_FORMATS } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { createThumbnail } from '../lib/image-thumbnail';
import { runPdf } from '../lib/pdf-job';
import { PDF_MERGE_MAX_BYTES, PDF_MERGE_MAX_FILES, PDF_MERGE_MAX_PAGES, type PdfImageSize, type PdfInput } from '../lib/pdf-limits';
import { parsePdfPages } from '../lib/pdf-range';
import { saveFile, type Deliver } from '../lib/save-file';
import { currentWasmUrl } from '../lib/wasm-url';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { FormNote, type FormTraits } from './FormNote';
import { LazyThumbnail, ListTools, SortableCards, sortByName } from './SortableCards';

/** `pages` 是整份的頁數，`thumb` 是第一頁的縮圖；圖片用到時才產生縮圖。 */
type Entry = PdfInput & { id: number; pages: number; thumb?: string; form?: FormTraits };
type Work = { label: string; percent: number };

const PICTURE_ACCEPT = `${PHOTO_ACCEPT},.avif,.bmp,image/avif,image/bmp`;
const PDF_ACCEPT = '.pdf,application/pdf';
const SIZES: ReadonlyArray<{ id: PdfImageSize; label: string }> = [
  { id: 'a4', label: 'A4，橫的圖片用橫頁' }, { id: 'a4-portrait', label: 'A4，全部直式' }, { id: 'original', label: '和圖片一樣大' },
];

/** 把 PDF 與圖片依序接成一份；`pictures` 是只收圖片的「圖片轉 PDF」。 */
export function PdfMerge({ pictures: picturesOnly = false }: { pictures?: boolean }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [size, setSize] = useState<PdfImageSize>('a4');
  /** 雙面列印：每份補成偶數頁。 */
  const [even, setEven] = useState(false);
  /** 每個檔案加一個書籤。 */
  const [titles, setTitles] = useState(false);
  const [work, setWork] = useState<Work | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const nextId = useRef(0);
  const running = useRef<AbortController | null>(null);
  const thumbs = useRef(new Set<string>());
  const busy = work !== null;

  useEffect(() => () => {
    running.current?.abort();
    for (const url of thumbs.current) URL.revokeObjectURL(url);
  }, []);

  const hasPicture = entries.some(({ picture }) => picture);
  const documents = entries.filter(({ picture }) => !picture).length;
  const [what, unit] = hasPicture ? (documents ? ['個檔案', '個'] : ['張圖片', '張']) : ['份 PDF', '份'];
  let total = 0;
  let problem = '';
  for (const [index, { range, pages }] of entries.entries()) {
    try {
      total += parsePdfPages(range, pages, PDF_MERGE_MAX_PAGES).length;
    } catch (failure) {
      problem ||= `第 ${index + 1} ${unit}：${(failure as Error).message}`;
    }
  }
  if (total > PDF_MERGE_MAX_PAGES) problem ||= `合計 ${total} 頁，最多 ${PDF_MERGE_MAX_PAGES} 頁`;
  const count = `${entries.length} ${what}${documents ? `，共 ${total} 頁` : ''}`;

  function change(next: Entry[], done = '') {
    for (const { thumb } of entries) {
      if (thumb && !next.some((entry) => entry.thumb === thumb)) {
        URL.revokeObjectURL(thumb);
        thumbs.current.delete(thumb);
      }
    }
    setEntries(next);
    setError('');
    setMessage(done);
  }

  /** 做一件可以取消的事；取消時回傳 null。 */
  async function run<T>(label: string, task: (signal: AbortSignal, report: (percent: number) => void) => Promise<T>): Promise<T | null> {
    const controller = running.current = new AbortController();
    setWork({ label, percent: 0 });
    setError('');
    setMessage('');
    try {
      return await task(controller.signal, (percent) => {
        if (!controller.signal.aborted) setWork({ label, percent });
      });
    } catch (failure) {
      if (controller.signal.aborted) setMessage('已取消');
      else setError(errorMessage(failure, '無法產生 PDF，請重試'));
      return null;
    } finally {
      setWork(null);
    }
  }

  async function addFiles(files: File[]) {
    const all = [...entries.map(({ file }) => file), ...files];
    if (all.length > PDF_MERGE_MAX_FILES || all.reduce((sum, file) => sum + file.size, 0) > PDF_MERGE_MAX_BYTES) {
      setError(`最多 ${PDF_MERGE_MAX_FILES} 個檔案，合計不得超過 200 MB`);
      return;
    }
    const isPicture = (file: File) => matchesAccept(file, PICTURE_ACCEPT);
    const pictureOf = (file: File): Entry => ({ id: ++nextId.current, file, range: '', picture: true, pages: 1 });
    if (files.every(isPicture)) return change([...entries, ...files.map(pictureOf)]);
    const added: Entry[] = [];
    const failed: string[] = [];
    await run('正在讀取檔案…', async (signal, report) => {
      for (const [index, file] of files.entries()) {
        signal.throwIfAborted();
        if (isPicture(file)) added.push(pictureOf(file));
        else {
          try {
            // 顯示頁面的元件較大，用到時才載入。
            const { readFirstPage } = await import('../lib/pdf-preview');
            const { pageCount, url, signed, hasForm } = await readFirstPage(file, signal);
            thumbs.current.add(url);
            added.push({ id: ++nextId.current, file, range: '', pages: pageCount, thumb: url, form: { name: file.name, signed, hasForm } });
          } catch (failure) {
            signal.throwIfAborted();
            failed.push(errorMessage(failure, `${file.name}：無法讀取 PDF`));
          }
        }
        report(Math.round((100 * (index + 1)) / files.length));
      }
    });
    // 讀得懂的先加入，其他的說明原因。
    if (added.length) setEntries((current) => [...current, ...added]);
    if (failed.length) setError(failed.join('；'));
  }

  async function make(deliver: Deliver) {
    const made = await run('正在產生 PDF…', (signal, report) => runPdf({
      type: 'merge', inputs: entries.map(({ file, range, picture }) => ({ file, range, picture })), even: even && entries.length > 1, titles: titles && documents > 0 && entries.length > 1, size, wasmUrl: currentWasmUrl(),
    }, signal, report));
    if (!made) return;
    const base = entries[0]!.file.name.replace(/\.[^.]+$/, '');
    // 圖片換了副檔名，不會和原檔同名；一份 PDF 只留幾頁時要分得出來。
    const suffix = entries.length > 1 ? '-merged' : hasPicture ? '' : '-pages';
    const file = new File([made.buffer], `${base}${suffix}.pdf`, { type: 'application/pdf' });
    deliver(file);
    setMessage(`完成，共 ${made.pageCount} 頁，${formatBytes(file.size)}`);
  }

  const limits = `最多 ${PDF_MERGE_MAX_FILES} ${picturesOnly ? '張' : '個'}、合計 200 MB`;
  return (
    <>
      {picturesOnly
        ? <FilePicker what="圖片" accept={PICTURE_ACCEPT} formats={`${PHOTO_FORMATS}、AVIF、BMP`} multiple limits={limits}
            disabled={busy} current={entries.length ? `已加入 ${count}` : undefined} onFiles={(files) => void addFiles(files)} />
        : <FilePicker what="PDF 或圖片" accept={`${PDF_ACCEPT},${PICTURE_ACCEPT}`} formats={`PDF、${PHOTO_FORMATS}、AVIF、BMP`} multiple
            limits={`${limits}，輸出最多 ${PDF_MERGE_MAX_PAGES.toLocaleString('en')} 頁；不支援加密檔案`}
            disabled={busy} current={entries.length ? `已加入 ${count}` : undefined} onFiles={(files) => void addFiles(files)} />}
      <section className="panel" aria-label={picturesOnly ? '圖片轉 PDF' : '合併 PDF'} aria-busy={busy} hidden={!entries.length}>
        {entries.length > 0 && (
          <>
            {hasPicture && (
              <label className="field">
                <span className="field__label">{documents ? '圖片的頁面' : '頁面大小'}</span>
                <select className="field__input" value={size} disabled={busy} onChange={(event) => {
                  setSize(event.currentTarget.value as PdfImageSize);
                  setMessage('');
                }}>
                  {SIZES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
            )}
            {documents > 0 && entries.length > 1 && (
              <label className="checkbox-row">
                <input type="checkbox" checked={even} disabled={busy} onChange={(event) => {
                  setEven(event.currentTarget.checked);
                  setMessage('');
                }} />
                雙面列印用：頁數是單數的檔案後面補一張空白頁，下一份就會從正面開始
              </label>
            )}
            {documents > 0 && entries.length > 1 && (
              <label className="checkbox-row">
                <input type="checkbox" checked={titles} disabled={busy} onChange={(event) => {
                  setTitles(event.currentTarget.checked);
                  setMessage('');
                }} />
                每個檔案加上書籤，名稱是檔名；檔案裡原本的書籤放在下一層
              </label>
            )}
            <FormNote files={entries.flatMap(({ form }) => form ?? [])} />
            <ListTools count={count} disabled={busy} onSort={entries.length > 1 ? () => change(sortByName(entries)) : undefined} onClear={() => change([])} />
            <SortableCards items={entries} label={hasPicture ? '檔案順序' : 'PDF 順序'} unit={unit!} disabled={busy} nameOf={({ file }) => file.name} onChange={change}
              renderThumbnail={({ file, thumb }) => (
                <LazyThumbnail name={file.name} load={(isWanted) => (thumb ? Promise.resolve(thumb) : createThumbnail(file, isWanted))} />
              )}
              renderDetails={({ id, file, picture, pages, range }, position) => (
                <>
                  <p className="pdf-page__name" title={file.name}><span>{file.name}</span>{!picture && <span>{pages} 頁</span>}</p>
                  {!picture && pages > 1 && (
                    <label className="merge-range">
                      <span className="field__label">留下的頁</span>
                      <input className="field__input" type="text" inputMode="text" autoComplete="off" value={range} placeholder="全部，或 1,3-5" maxLength={4096} disabled={busy}
                        aria-label={`第 ${position} ${unit}要留下的頁碼，留白就是全部`}
                        onChange={(event) => change(entries.map((entry) => (entry.id === id ? { ...entry, range: event.target.value } : entry)))} />
                    </label>
                  )}
                </>
              )} />
          </>
        )}
      </section>
      {entries.length > 0 || busy ? (
        <ActionBar error={error || problem} progress={work && work.percent} status={work ? work.label : message || count}>
          {work && <button type="button" className="btn btn--secondary" onClick={() => running.current?.abort()}>取消</button>}
          {!busy && <ContinueButton disabled={problem !== ''} onUse={(deliver) => void make(deliver)} />}
          <button type="button" className="btn btn--primary" disabled={busy || problem !== ''} onClick={() => void make(saveFile)}>下載 PDF</button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
