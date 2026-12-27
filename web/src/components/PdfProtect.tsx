import { useId, useState } from 'react';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { PDF_STAMP_MAX_BYTES } from '../lib/pdf-limits';
import { isWeakPassword, passwordProblem } from '../lib/pdf-password';
import { ActionBar } from './ActionBar';
import { FilePicker } from './FilePicker';
import { usePdfEditor } from './usePdfEditor';

/** 替整份 PDF 加上打開時要輸入的密碼。加密後其他工具也打不開，所以沒有「接著處理」。 */
export function PdfProtect() {
  const editor = usePdfEditor();
  const { source, loading, saving, status, error, touch } = editor;
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [shown, setShown] = useState(false);
  const formId = useId();
  const busy = loading || saving;
  const problem = passwordProblem(password);
  // 還在輸入、到目前為止都對的時候不算錯。
  const different = !password.startsWith(again);
  const missing = !password ? '請輸入密碼' : problem ? '請更換密碼' : different ? '兩次輸入的密碼不一樣' : again !== password ? '請再輸入一次密碼' : '';

  const field = (label: string, value: string, change: (next: string) => void, wrong: boolean) => (
    <label className="field">
      <span className="field__label">{label}</span>
      <input className="field__input" type={shown ? 'text' : 'password'} value={value} disabled={busy}
        autoComplete="new-password" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-invalid={wrong}
        onChange={(event) => {
          change(event.currentTarget.value);
          touch();
        }} />
    </label>
  );

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；已經加密的檔案不能再加" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${source.preview.pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file)} />
      {source && (
        <section className="panel" aria-label="加密碼" aria-busy={busy}>
          <form id={formId} className="pdf-protect" onSubmit={(event) => {
            event.preventDefault();
            if (busy || missing) return;
            void editor.download(source, { suffix: 'protected', failed: '無法加上密碼', done: '已下載，打開時要輸入密碼' },
              () => ({ type: 'protect', file: source.file, password }));
          }}>
            {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，加上密碼後簽章會失效。</p>}
            <div className="field-grid">
              {field('密碼', password, setPassword, problem !== null)}
              {field('再輸入一次', again, setAgain, different)}
            </div>
            <label className="checkbox-row">
              <input type="checkbox" checked={shown} onChange={(event) => setShown(event.currentTarget.checked)} />
              顯示密碼
            </label>
            {problem
              ? <p role="alert" className="alert alert--error">{problem}</p>
              : password && isWeakPassword(password) && <p className="alert alert--note">這個密碼可能很快就會被試出來。建議 12 個字以上，混合英文與數字。</p>}
            <p className="field__hint">請記好密碼並保留原檔。忘記密碼就打不開，也沒有辦法找回來。寄出檔案時，請用另一種方式告訴對方密碼。</p>
          </form>
        </section>
      )}
      {source || loading ? (
        <ActionBar error={error} progress={editor.progress}
          status={loading ? '正在讀取 PDF…' : saving ? '正在加上密碼…' : status || missing || '下載的檔案會加上密碼，原檔不變'}>
          {saving && <button type="button" className="btn btn--secondary" onClick={editor.cancel}>取消</button>}
          {source && <button type="submit" form={formId} className="btn btn--primary" disabled={busy || missing !== ''}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
