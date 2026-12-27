import { useEffect, useMemo, useRef, useState } from 'react';
import { isNumericCell, toCellValue } from '../lib/cell-value';
import { csvFile } from '../lib/csv';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import { PDF_TEXT_MAX_BYTES, PDF_TEXT_MAX_PAGES } from '../lib/pdf-limits';
import { findTables, joinTables, type PdfTable } from '../lib/pdf-table';
import { looksGarbled } from '../lib/pdf-text';
import { saveFile } from '../lib/save-file';
import { buildXlsx, onOneSheet, XLSX_TYPE, type Sheet } from '../lib/xlsx';
import { zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

/** 每個表格先顯示這麼多列，要看再展開；展開也有上限，太長會卡住。 */
const [PREVIEW_ROWS, FULL_ROWS] = [6, 500];

interface Options {
  format: 'xlsx' | 'csv';
  join: boolean;
  numbers: boolean;
  together: boolean;
}
const START: Options = { format: 'xlsx', join: true, numbers: true, together: false };

const pagesOf = ({ page, lastPage }: PdfTable) => (page === lastPage ? `第 ${page + 1} 頁` : `第 ${page + 1}–${lastPage + 1} 頁`);

function TablePreview({ table, name }: { table: PdfTable; name: string }) {
  const [open, setOpen] = useState(false);
  const rows = table.rows.slice(0, open ? FULL_ROWS : PREVIEW_ROWS);
  const merges = new Map(table.merges.map((merge) => [`${merge.row},${merge.column}`, merge]));
  const hidden = new Set(table.merges.flatMap(({ row, column, rows: height, columns: width }) => (
    Array.from({ length: height * width - 1 }, (_, index) => `${row + Math.floor((index + 1) / width)},${column + ((index + 1) % width)}`)
  )));
  return (
    <>
      <div className="found-table__scroll" role="region" aria-label={`${name}的內容`} tabIndex={0}>
        <table>
          <tbody>
            {rows.map((row, at) => (
              <tr key={at}>
                {row.map((cell, column) => {
                  if (hidden.has(`${at},${column}`)) return null;
                  const merge = merges.get(`${at},${column}`);
                  return (
                    <td key={column} colSpan={merge?.columns} rowSpan={merge && Math.min(merge.rows, rows.length - at)} className={isNumericCell(cell) ? 'found-table__number' : undefined}>{cell}</td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.rows.length > PREVIEW_ROWS && (
        <button type="button" className="btn btn--secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? '收起來' : table.rows.length > FULL_ROWS ? `顯示前 ${FULL_ROWS} 列` : `顯示全部 ${table.rows.length.toLocaleString()} 列`}
        </button>
      )}
    </>
  );
}

/** 找出 PDF 裡的表格，存成 Excel 或 CSV；整份讀過一次，改設定時不用重讀。 */
export function PdfTables() {
  const { source, loading, status: opened, error, openFile, setError, touch } = usePdfEditor();
  const [options, setOptions] = useState(START);
  const [found, setFound] = useState<{ tables: PdfTable[]; hasText: boolean } | null>(null);
  /** 不要的表格，用開始的位置記住；接不接起來都認得。 */
  const [dropped, setDropped] = useState<ReadonlySet<PdfTable>>(new Set());
  const [progress, setProgress] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState('');
  const work = useRef<AbortController | null>(null);
  useEffect(() => () => work.current?.abort(), []);

  async function read({ preview }: PdfSource) {
    work.current?.abort();
    const controller = new AbortController();
    work.current = controller;
    setFound(null);
    setDropped(new Set());
    setProgress(0);
    try {
      const tables: PdfTable[] = [];
      let hasText = false;
      const count = Math.min(preview.pageCount, PDF_TEXT_MAX_PAGES);
      for (let page = 0; page < count; page++) {
        const marks = await preview.marks(page);
        if (controller.signal.aborted) return;
        hasText ||= marks.letters.some(({ text }) => text.trim());
        tables.push(...findTables(marks, page));
        setProgress(Math.round(((page + 1) / count) * 100));
      }
      setFound({ tables, hasText });
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorMessage(failure, '讀不出表格，檔案可能已損壞'));
    } finally {
      if (!controller.signal.aborted) setProgress(null);
    }
  }

  const tables = useMemo(() => (options.join ? joinTables(found?.tables ?? []) : found?.tables ?? []), [found, options.join]);
  const isDropped = (table: PdfTable) => [...dropped].some(({ page, top }) => page === table.page && top === table.top);
  const chosen = tables.filter((table) => !isDropped(table));
  const garbled = useMemo(() => looksGarbled({ lines: tables.map(({ rows }) => ({ text: rows.flat().join('') })) }), [tables]);
  const everything = chosen.length === tables.length;
  const zipped = options.format === 'csv' && chosen.length > 1;
  const busy = loading || saving || progress !== null;

  function change(patch: Partial<Options>) {
    setOptions({ ...options, ...patch });
    setNote('');
    touch();
  }
  function drop(next: Iterable<PdfTable>) {
    setDropped(new Set(next));
    setNote('');
    touch();
  }

  async function download() {
    setSaving(true);
    setError('');
    const base = source!.file.name.replace(/\.pdf$/i, '');
    try {
      if (options.format === 'xlsx') {
        const sheets = tables.flatMap((table, index): Sheet[] => (isDropped(table) ? [] : [{
          name: `表格 ${index + 1}`, merges: table.merges, rows: table.rows.map((row) => row.map((cell) => (options.numbers ? toCellValue(cell) : cell))),
        }]));
        const blob = await buildXlsx(options.together && sheets.length > 1 ? [onOneSheet(sheets)] : sheets);
        saveFile(new File([blob], `${base}.xlsx`, { type: XLSX_TYPE }));
      } else if (zipped) {
        const files = tables.flatMap((table, index) => (isDropped(table) ? [] : [csvFile(`${base}-${index + 1}.csv`, table.rows)]));
        saveFile(new File([await zipBlobs(files.map((file) => ({ name: file.name, blob: file })))], `${base}-csv.zip`, { type: 'application/zip' }));
      } else saveFile(csvFile(`${base}.csv`, chosen[0]!.rows));
      setNote(`已下載 ${chosen.length.toLocaleString()} 個表格`);
    } catch (failure) {
      setError(errorMessage(failure, '無法產生檔案，請少選幾個表格再試'));
    } finally {
      setSaving(false);
    }
  }

  const extra = [
    options.join ? '跨頁接成一個' : '每頁分開',
    ...(options.format === 'xlsx' ? [options.numbers ? '數字可以計算' : '全部當文字', ...(options.together && chosen.length > 1 ? ['放在同一張'] : [])] : []),
  ].join('、');
  const total = chosen.reduce((sum, { rows }) => sum + rows.length, 0);
  const status = loading ? '正在讀取 PDF…'
    : progress !== null ? `正在找表格，共 ${source!.preview.pageCount.toLocaleString()} 頁`
    : saving ? '正在產生檔案…'
    : note || (tables.length ? `已選 ${chosen.length.toLocaleString()} 個表格，共 ${total.toLocaleString()} 列` : found ? '沒有找到表格' : opened);

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF"
        limits={`最大 200 MB、${PDF_TEXT_MAX_PAGES.toLocaleString()} 頁；掃描檔沒有文字，不能轉換`} maxBytes={PDF_TEXT_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${source.preview.pageCount} 頁）` : undefined}
        onFiles={([file]) => void openFile(file, (preview) => {
          setNote('');
          void read({ file: file!, preview });
        })} />
      <section className="panel" aria-label="PDF 裡的表格" aria-busy={progress !== null} hidden={!found}>
        {found && !found.hasText && <p className="alert alert--note">這份 PDF 沒有文字，可能是掃描或拍照做成的，每一頁都是一張圖片。目前不能辨識圖片裡的字。</p>}
        {found?.hasText && !tables.length && <p className="alert alert--note">這份 PDF 裡沒有找到表格。只要文字的話，可以改用「PDF 轉文字」。</p>}
        {garbled && <p className="alert alert--note">取出來大多是符號，因為這份 PDF 沒有記下每個字是什麼。用其他軟體複製也會一樣。</p>}
        {tables.length > 0 && (
          <>
            {tables.length > 1 && (
              <div className="list-tools">
                <strong>已選 {chosen.length}／{tables.length} 個表格</strong>
                <button type="button" className="btn btn--secondary" disabled={saving} onClick={() => drop(everything ? tables : [])}>{everything ? '取消全選' : '全選'}</button>
              </div>
            )}
            <ul className="found-tables" aria-label="找到的表格">
              {tables.map((table, index) => {
                const name = `表格 ${index + 1}`;
                return (
                  <li key={`${table.page}-${table.top}`} className="found-table">
                    <label className="checkbox-row">
                      <input type="checkbox" checked={!isDropped(table)} disabled={saving}
                        onChange={(event) => drop(event.currentTarget.checked ? [...dropped].filter(({ page, top }) => page !== table.page || top !== table.top) : [...dropped, table])} />
                      <span><strong>{name}</strong> · {pagesOf(table)} · {table.rows.length.toLocaleString()} 列 {table.columns.length} 欄</span>
                    </label>
                    <TablePreview table={table} name={name} />
                  </li>
                );
              })}
            </ul>
            <Fold title="其他調整" value={extra}>
              <label className="checkbox-row">
                <input type="checkbox" checked={options.join} onChange={(event) => change({ join: event.currentTarget.checked })} />
                把跨頁的表格接成一個，重複的標題只留一次
              </label>
              {options.format === 'xlsx' && (
                <>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={options.numbers} onChange={(event) => change({ numbers: event.currentTarget.checked })} />
                    數字與日期可以加總、排序；帳號與編號仍然是文字
                  </label>
                  {tables.length > 1 && (
                    <label className="checkbox-row">
                      <input type="checkbox" checked={options.together} onChange={(event) => change({ together: event.currentTarget.checked })} />
                      所有表格放在同一張工作表
                    </label>
                  )}
                </>
              )}
            </Fold>
            <div className="field-grid">
              <label className="field">
                <span className="field__label">格式</span>
                <select className="field__input" value={options.format} disabled={saving} onChange={(event) => change({ format: event.currentTarget.value as Options['format'] })}>
                  <option value="xlsx">Excel（XLSX）</option>
                  <option value="csv">CSV（純文字，每個表格一個檔案）</option>
                </select>
              </label>
            </div>
          </>
        )}
      </section>
      {source || loading ? (
        <ActionBar error={error} progress={progress} status={status}>
          <button type="button" className="btn btn--primary" disabled={busy || !chosen.length} onClick={() => void download()}>
            {options.format === 'xlsx' ? '下載 Excel' : zipped ? '下載 ZIP' : '下載 CSV'}
          </button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
