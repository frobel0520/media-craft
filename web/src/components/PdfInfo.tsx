import { useState } from 'react';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { PDF_STAMP_MAX_BYTES, type PdfInfoField, type PdfInfoTexts } from '../lib/pdf-limits';
import type { Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { usePdfEditor, type PdfSource } from './usePdfEditor';
import { usePdfInfo } from './usePdfInfo';

const LABELS: Record<PdfInfoField, string> = { title: '標題', author: '作者', subject: '主旨', keywords: '關鍵字' };
const FIELDS = Object.keys(LABELS) as PdfInfoField[];
const EMPTY: PdfInfoTexts = { title: '', author: '', subject: '', keywords: '' };

/** 查看、修改或清除 PDF 的作者、標題、軟體等資訊。 */
export function PdfInfo() {
  const editor = usePdfEditor();
  const { source, loading, saving, status, error, touch } = editor;
  const info = usePdfInfo(source, editor.setError);
  /** 使用者改過的欄位；沒有改的跟著檔案。 */
  const [edits, setEdits] = useState<Partial<PdfInfoTexts>>({});
  const [wipe, setWipe] = useState(false);
  const busy = loading || saving;
  const before = info?.texts ?? EMPTY;
  const texts = { ...(wipe ? EMPTY : before), ...edits };
  const tidy = Object.fromEntries(FIELDS.map((field) => [field, texts[field].trim()])) as PdfInfoTexts;
  const has = Boolean(info && (info.rows.length || FIELDS.some((field) => before[field])));
  const changed = Boolean(info) && ((wipe && has) || FIELDS.some((field) => tidy[field] !== before[field]));

  function reset(all: boolean) {
    setWipe(all);
    setEdits({});
    touch();
  }

  function download(from: PdfSource, deliver?: Deliver) {
    void editor.download(from, { suffix: wipe ? 'clean' : 'info', failed: '無法修改這份 PDF 的資訊', done: wipe ? '已下載，原本的資訊都清除了' : '已下載', deliver },
      () => ({ type: 'info', file: from.file, texts: tidy, wipe }));
  }

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${source.preview.pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file, () => reset(false))} />
      {source && info && (
        <section className="panel pdf-info" aria-label="文件資訊" aria-busy={busy}>
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，修改後簽章會失效。</p>}
          <div className="field-grid">
            {FIELDS.map((field) => (
              <label key={field} className="field">
                <span className="field__label">{LABELS[field]}</span>
                <input className="field__input" type="text" value={texts[field]} disabled={busy} autoComplete="off"
                  onChange={(event) => {
                    setEdits({ ...edits, [field]: event.currentTarget.value });
                    touch();
                  }} />
              </label>
            ))}
          </div>
          {info.rows.length > 0 && (
            <div className="info-list">
              <h2 className="info-list__name">{wipe ? '下載時會清除' : '檔案裡還有'}</h2>
              <dl className={`info-list__rows ${wipe ? 'pdf-info__wiped' : ''}`}>
                {info.rows.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
              </dl>
            </div>
          )}
          {info.attachments.length > 0 && (
            <p className="alert alert--note">這份 PDF 夾帶了 {info.attachments.length} 個附件，不會清除：{info.attachments.join('、')}</p>
          )}
          {has ? (
            <div className="pdf-file-actions">
              <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => reset(!wipe)}>{wipe ? '還原' : '清除全部資訊'}</button>
            </div>
          ) : <p className="field__hint">這份 PDF 沒有作者、軟體等資訊。</p>}
          <p className="field__hint">這裡的資訊不會印出來，但拿到檔案的人看得到。頁面上寫的名字要用「塗黑個資」移除。</p>
        </section>
      )}
      {source || loading ? (
        <ActionBar error={error} progress={editor.progress}
          status={loading || (source && !info && !error) ? '正在讀取 PDF…' : saving ? '正在修改資訊…'
            : status || (!changed ? '還沒有修改' : wipe ? '下載的檔案不會有原本的資訊' : '頁面內容維持原樣')}>
          {saving && <button type="button" className="btn btn--secondary" onClick={editor.cancel}>取消</button>}
          {source && changed && <ContinueButton disabled={busy} onUse={(deliver) => download(source, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={busy || !changed} onClick={() => download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
