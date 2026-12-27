import { useState } from 'react';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { PDF_STAMP_MAX_BYTES, type PdfFlattenOptions } from '../lib/pdf-limits';
import type { Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { useEntry, usePresets } from './ToolPane';
import { usePdfEditor, type PdfSource } from './usePdfEditor';
import { usePdfInfo } from './usePdfInfo';

const NOTES: ReadonlyArray<{ id: PdfFlattenOptions['notes']; label: string }> = [
  { id: 'fix', label: '固定在頁面上' }, { id: 'remove', label: '全部移除' }, { id: 'keep', label: '保留，還能修改' },
];

const FIX: PdfFlattenOptions = { fields: true, notes: 'fix' };
const REMOVE: PdfFlattenOptions = { fields: false, notes: 'remove' };

/** 把表單欄位與註解變成頁面的內容，或移除註解。 */
export function PdfFlatten() {
  const editor = usePdfEditor();
  const { source, loading, saving, status, error, touch } = editor;
  const info = usePdfInfo(source, editor.setError);
  const [options, setOptions] = useState(FIX);
  const busy = loading || saving;
  const { fields = 0, notes = 0, bare = 0 } = info ?? {};
  /** 只移除註解，表單欄位不動。 */
  const onlyRemoves = options.notes === 'remove' && !(options.fields && fields > 0);
  const [fixesFields, fixable] = [options.fields && fields > 0, options.notes === 'remove' ? notes : options.notes === 'fix' ? notes - bare : 0];
  const ready = fixesFields || fixable > 0;

  useEntry(busy, usePresets({ fix: () => change(FIX), remove: (on) => change(on ? REMOVE : FIX) }, source !== null));

  function change(patch: Partial<PdfFlattenOptions>) {
    setOptions({ ...options, ...patch });
    touch();
  }

  function download(from: PdfSource, deliver?: Deliver) {
    void editor.download(from, { suffix: onlyRemoves ? 'no-comments' : 'flat', failed: onlyRemoves ? '無法移除這份 PDF 的註解' : '無法固定這份 PDF 的內容', done: onlyRemoves ? '已下載，註解都移除了' : '已下載，不能再改了', deliver },
      () => ({ type: 'flatten', file: from.file, options }));
  }

  const plan = [
    ...(fixesFields ? [`${fields} 個欄位會固定`] : []),
    ...(fixable ? [`${fixable} 個註解會${options.notes === 'fix' ? '固定' : '移除'}`] : []),
  ].join('，');

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${source.preview.pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file)} />
      {source && info && (
        <section className="panel pdf-info" aria-label="固定表單與註解" aria-busy={busy}>
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，固定後簽章會失效，只剩下圖樣。</p>}
          {fields > 0 && (
            <label className="checkbox-row">
              <input type="checkbox" checked={options.fields} disabled={busy} onChange={(event) => change({ fields: event.currentTarget.checked })} />
              固定 {fields} 個表單欄位，填好的內容不能再改
            </label>
          )}
          {notes > 0 && (
            <label className="field">
              <span className="field__label">{notes} 個註解（螢光筆、便利貼、手寫等）</span>
              <select className="field__input" value={options.notes} disabled={busy}
                onChange={(event) => change({ notes: event.currentTarget.value as PdfFlattenOptions['notes'] })}>
                {NOTES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
          )}
          {notes > 0 && options.notes === 'fix' && (
            <p className="field__hint">便利貼只會留下圖示，點開才看得到的文字不會保留。{bare > 0 && `有 ${bare} 個註解沒有存下外觀，會維持原樣。`}</p>
          )}
          <p className="field__hint">{ready ? `連結與附件維持原樣。${onlyRemoves ? '移除' : '固定'}後不能還原，請保留原檔。` : notes ? '目前的設定不會改變這份 PDF。'
            : onlyRemoves ? '這份 PDF 沒有註解，不用移除。' : fields ? '要固定表單欄位，請勾選上面的選項。' : '這份 PDF 沒有表單欄位，也沒有註解，不用固定。'}</p>
        </section>
      )}
      {source || loading ? (
        <ActionBar error={error} progress={editor.progress}
          status={loading || (source && !info && !error) ? '正在讀取 PDF…' : saving ? (onlyRemoves ? '正在移除註解…' : '正在固定內容…') : status || plan || (onlyRemoves ? '沒有要移除的註解' : '沒有要固定的內容')}>
          {saving && <button type="button" className="btn btn--secondary" onClick={editor.cancel}>取消</button>}
          {source && ready && <ContinueButton disabled={busy} onUse={(deliver) => download(source, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={busy || !ready} onClick={() => download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
