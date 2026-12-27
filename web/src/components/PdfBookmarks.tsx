import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import type { SourcePage } from '../lib/pdf-blocks';
import { fromHeadings, fromToc, insertRow, moveRow, parseToc, removeRow, shiftRow, toRows, type BookmarkRow } from '../lib/pdf-bookmark-list';
import { readDocument } from '../lib/pdf-document';
import { findParts } from '../lib/pdf-figures';
import { findHeadings } from '../lib/pdf-headings';
import { readOutline } from '../lib/pdf-job';
import { PDF_HEADINGS_MAX_PAGES, PDF_STAMP_MAX_BYTES } from '../lib/pdf-limits';
import { linesOn, titleOf, type PageLine } from '../lib/pdf-page-lines';
import type { Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { NumberField } from './NumberField';
import { PdfPageStage } from './PdfPageStage';
import { useEdits } from './useEdits';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

/** 在 PDF 裡加書籤，或修改原本的書籤。 */
export function PdfBookmarks() {
  const editor = usePdfEditor({ fontNames: true });
  const { source, page, loading, saving, progress, status, error } = editor;
  const edits = useEdits<BookmarkRow>();
  const { items, commit, current } = edits;
  /** 檔案裡原本的書籤；還沒讀完時是 null。 */
  const [start, setStart] = useState<{ rows: readonly BookmarkRow[]; shown: boolean } | null>(null);
  const [show, setShow] = useState(true);
  /** 這一頁上的每一行字。 */
  const [text, setText] = useState<{ page: number; width: number; height: number; lines: PageLine[] } | null>(null);
  const [toc, setToc] = useState('');
  const [first, setFirst] = useState(1);
  /** 正在找標題，0–100。 */
  const [finding, setFinding] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const work = useRef<AbortController | null>(null);
  const list = useRef<HTMLOListElement>(null);
  /** 選了一個書籤之後焦點放在哪裡；手機上放進輸入框會跳出鍵盤，所以要改名時才放。 */
  const focusNext = useRef<'title' | 'item' | null>(null);
  /** 項目換位置時瀏覽器會讓按鈕失去焦點，補回來才能連續操作。 */
  const held = useRef<HTMLElement | null>(null);

  const pageCount = source?.preview.pageCount ?? 0;
  const busy = loading || saving || finding !== null || (source !== null && !start);
  const here = text?.page === page ? text : null;
  const changed = start !== null && (items !== start.rows || (items.length > 0 && show && !start.shown));
  const contents = parseToc(toc);
  const planned = fromToc(contents, first, pageCount, () => 0);

  // 改過之後，先前「已下載」的說明不再適用。
  useEffect(() => editor.touch(), [items, show]);
  useEffect(() => () => work.current?.abort(), []);

  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    readOutline(source.file, controller.signal).then(({ bookmarks, shown }) => {
      const rows = toRows(bookmarks, edits.newId);
      edits.load(rows);
      setStart({ rows, shown });
    }, (failure) => { if (!controller.signal.aborted) editor.setError(errorMessage(failure, '無法讀取書籤，請重試')); });
    return () => controller.abort();
  }, [source]);

  useEffect(() => {
    if (!source) return;
    let stale = false;
    const { preview } = source;
    Promise.all([preview.pieces(page), preview.size(page)]).then(
      ([pieces, size]) => { if (!stale) setText({ page, ...size, lines: linesOn(pieces) }); },
      () => { if (!stale) setText({ page, width: 1, height: 1, lines: [] }); },
    );
    return () => { stale = true; };
  }, [source, page]);

  useEffect(() => {
    const row = current && list.current?.querySelector<HTMLElement>('.bookmark-list__item--on');
    if (!row) return;
    // 只捲動清單，頁面留在原來的地方。
    const { scrollTop, clientHeight } = list.current!;
    if (row.offsetTop < scrollTop || row.offsetTop + row.offsetHeight > scrollTop + clientHeight) list.current!.scrollTop = row.offsetTop - 60;
    if (focusNext.current === 'title') row.querySelector('input')?.select();
    else if (focusNext.current) row.querySelector<HTMLElement>('.bookmark-list__edit')?.focus({ preventScroll: true });
    focusNext.current = null;
  }, [current?.id]);

  useLayoutEffect(() => {
    held.current?.focus({ preventScroll: true });
    held.current = null;
  }, [items]);

  function change(next: readonly BookmarkRow[] | null, message = '', kind = '') {
    if (!next) return;
    commit(next, kind);
    setNote(message);
  }

  function move(next: readonly BookmarkRow[] | null | undefined, { currentTarget }: MouseEvent<HTMLElement>) {
    held.current = currentTarget;
    change(next ?? null);
  }

  function replaceAll(rows: readonly BookmarkRow[], message: string) {
    change(rows, message);
    edits.select(null);
  }

  function add(line?: PageLine) {
    const id = edits.newId();
    const heading = line ?? (here && titleOf(here.lines));
    const title = heading?.text ?? `第 ${page + 1} 頁`;
    change(insertRow(items, { id, title, open: true, page, ...(heading && { top: Math.max(0, heading.top - 8) }) }), `已加入「${title}」`);
    edits.select(id);
    focusNext.current = heading ? null : 'title';
  }

  function choose(row: BookmarkRow) {
    edits.select(row.id);
    focusNext.current = 'item';
    if (row.page !== null) editor.setPage(row.page);
  }

  async function find({ preview }: PdfSource) {
    const { signal } = work.current = new AbortController();
    setFinding(0);
    setNote('');
    editor.touch();
    try {
      const sources: SourcePage[] = [];
      for (let at = 0; at < preview.pageCount; at++) {
        const [content, size] = [await preview.marks(at), await preview.size(at)];
        signal.throwIfAborted();
        sources.push({ content, size, links: [], parts: findParts(content, size, at) });
        setFinding(Math.round(((at + 1) / preview.pageCount) * 95));
      }
      const headings = findHeadings(await readDocument(sources, { pictures: false, breaks: false, anySize: true }, signal));
      if (headings.length) replaceAll(fromHeadings(headings, edits.newId), `找到 ${headings.length} 個標題${items.length ? '，已換掉原本的書籤' : ''}`);
      else setNote(sources.some(({ content }) => content.letters.length) ? '找不到標題，請翻到要的頁面，自己加書籤' : '這份 PDF 沒有文字，可能是掃描檔。可以貼上目錄，或翻到要的頁面自己加');
    } catch (failure) {
      if (signal.aborted) setNote('已取消');
      else editor.setError(errorMessage(failure, '讀不出標題，檔案可能已損壞'));
    } finally {
      setFinding(null);
    }
  }

  function download(from: PdfSource, deliver?: Deliver) {
    const rows = items.map((row) => ({ ...row, title: row.title.trim() || (row.page === null ? '未命名' : `第 ${row.page + 1} 頁`) }));
    void editor.download(from, { suffix: 'bookmarks', failed: '無法寫入書籤', done: rows.length ? `已下載，共 ${rows.length} 個書籤` : '已下載，書籤都拿掉了', deliver },
      () => ({ type: 'bookmarks', file: from.file, rows, show }));
  }

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file, () => {
          edits.reset();
          setStart(null);
          setText(null);
          setToc('');
          setFirst(1);
          setNote('');
        })} />
      {source && start && (
        <section className="panel pdf-bookmarks" aria-label="PDF 書籤" aria-busy={busy}>
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，修改書籤後簽章會失效。</p>}
          <div className="pdf-bookmarks__list">
            <div className="transform-toolbar">
              <button type="button" className="btn btn--secondary" disabled={busy || pageCount > PDF_HEADINGS_MAX_PAGES} onClick={() => void find(source)}>自動找標題</button>
              <button type="button" className="btn btn--secondary" disabled={busy || !edits.canUndo} onClick={edits.undo}>復原</button>
              <button type="button" className="btn btn--secondary" disabled={busy || !edits.canRedo} onClick={edits.redo}>重做</button>
              <button type="button" className="btn btn--ghost" disabled={busy || !items.length} onClick={() => replaceAll([], '已清空，可以復原')}>清空</button>
            </div>
            {items.length ? (
              <ol ref={list} className="bookmark-list" aria-label="書籤">
                {items.map((row, index) => {
                  const isOn = current?.id === row.id;
                  const replace = (next: BookmarkRow, kind: string) => change(items.map((each) => (each.id === row.id ? next : each)), '', `${kind}${row.id}`);
                  const [inward, outward, up, down] = isOn ? [shiftRow(items, index, 1), shiftRow(items, index, -1), moveRow(items, index, -1), moveRow(items, index, 1)] : [];
                  return (
                    <li key={row.id} className={`bookmark-list__item ${isOn ? 'bookmark-list__item--on' : ''}`} style={{ paddingLeft: `${Math.min(row.level, 6) * 20}px` }}>
                      {isOn ? (
                        <div className="bookmark-list__edit" role="group" aria-label={`修改「${row.title}」`} tabIndex={-1}>
                          <label className="field">
                            <span className="field__label">書籤名稱</span>
                            <input className="field__input" value={row.title} maxLength={300} disabled={busy} autoComplete="off"
                              onChange={(event) => replace({ ...row, title: event.currentTarget.value }, 'title')}
                              onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) edits.select(null); }} />
                          </label>
                          {row.uri && row.page === null ? <p className="field__hint">打開網站：{row.uri}</p> : (
                            <NumberField id={`bookmark-page-${row.id}`} label="第幾頁" value={(row.page ?? 0) + 1} min={1} max={pageCount} disabled={busy} onChange={(value) => {
                              const { top: _, ...rest } = row;
                              replace({ ...rest, page: value - 1 }, 'page');
                              editor.setPage(value - 1);
                            }} />
                          )}
                          <div className="transform-toolbar">
                            <button type="button" className="btn btn--compact btn--secondary" disabled={busy || !up} onClick={(event) => move(up, event)}>上移</button>
                            <button type="button" className="btn btn--compact btn--secondary" disabled={busy || !down} onClick={(event) => move(down, event)}>下移</button>
                            <button type="button" className="btn btn--compact btn--secondary" disabled={busy || !inward} onClick={(event) => move(inward, event)}>往內一層</button>
                            <button type="button" className="btn btn--compact btn--secondary" disabled={busy || !outward} onClick={(event) => move(outward, event)}>往外一層</button>
                            <button type="button" className="btn btn--compact btn--secondary" disabled={busy} onClick={() => {
                              change(removeRow(items, index), '已刪除，可以復原');
                              edits.select(null);
                            }}>刪除</button>
                          </div>
                        </div>
                      ) : (
                        <button type="button" className="bookmark-list__row" disabled={busy} onClick={() => choose(row)}>
                          <span>{row.title || '（沒有名稱）'}</span>
                          <span className="muted">{row.page === null ? (row.uri ? '網站' : '沒有頁面') : `第 ${row.page + 1} 頁`}</span>
                        </button>
                      )}
                    </li>
                  );
                })}
              </ol>
            ) : <p className="field__hint">還沒有書籤。可以自動找標題、貼上目錄，或翻到要的頁面自己加。</p>}
            <Fold title="貼上目錄" value={contents.length ? `讀到 ${contents.length} 行` : '有現成的目錄時'}>
              <label className="field">
                <span className="field__label">目錄內容</span>
                <textarea className="field__input" rows={6} value={toc} disabled={busy} placeholder={'第一章 緒論……1\n  1.1 研究動機……3'} onChange={(event) => setToc(event.currentTarget.value)} />
                <span className="field__hint">一行一個，最後面是頁碼。前面有空格的放在下一層；沒有空格時看編號。</span>
              </label>
              <NumberField id="bookmark-first" label="目錄的第 1 頁是 PDF 的第幾頁" value={first} min={1} max={Math.max(1, pageCount)} disabled={busy} onChange={setFirst}
                hint="前面有封面或前言時，兩邊的頁碼會不一樣" />
              {planned.outside > 0 && <p className="field__hint" role="alert">有 {planned.outside} 行的頁碼超出這份 PDF，請檢查頁碼，或上面填的第幾頁。</p>}
              <button type="button" className="btn btn--secondary" disabled={busy || !contents.length || planned.outside > 0}
                onClick={() => replaceAll(fromToc(contents, first, pageCount, edits.newId).rows, `已加入 ${contents.length} 個書籤${items.length ? '，換掉原本的' : ''}`)}>用這份目錄</button>
            </Fold>
            <label className="checkbox-row">
              <input type="checkbox" checked={show} disabled={busy} onChange={(event) => setShow(event.currentTarget.checked)} />
              打開檔案時顯示書籤
            </label>
          </div>
          <div className="pdf-bookmarks__page">
            <div className="transform-toolbar">
              <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => add()}>在第 {page + 1} 頁加書籤</button>
              {here && here.lines.length > 0 && <span className="field__hint">也可以直接點頁面上的文字</span>}
            </div>
            <PdfPageStage preview={source.preview} page={page} disabled={busy} onPage={(next) => {
              editor.setPage(next);
              edits.select(null);
            }}>
              {() => here && (
                <div className="bookmark-lines">
                  {here.lines.map((line, index) => (
                    <button key={index} type="button" tabIndex={-1} disabled={busy} title="加成書籤" aria-label={`把「${line.text}」加成書籤`} onClick={() => add(line)}
                      style={{ left: `${(line.left / here.width) * 100}%`, top: `${(line.top / here.height) * 100}%`, width: `${((line.right - line.left) / here.width) * 100}%`, height: `${((line.bottom - line.top) / here.height) * 100}%` }} />
                  ))}
                </div>
              )}
            </PdfPageStage>
          </div>
        </section>
      )}
      {source || loading ? (
        <ActionBar error={error} progress={finding ?? progress}
          status={loading || (source && !start && !error) ? '正在讀取 PDF…' : finding !== null ? `正在找標題，共 ${pageCount.toLocaleString()} 頁` : saving ? '正在寫入書籤…'
            : status || note || (items.length ? `${items.length} 個書籤` : '還沒有書籤')}>
          {(saving || finding !== null) && <button type="button" className="btn btn--secondary" onClick={() => (saving ? editor.cancel() : work.current?.abort())}>取消</button>}
          {source && changed && <ContinueButton disabled={busy} onUse={(deliver) => download(source, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={busy || !changed} onClick={() => download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
