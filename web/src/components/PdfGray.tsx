import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { PDF_STAMP_MAX_BYTES } from '../lib/pdf-limits';
import type { Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { PdfPageStage } from './PdfPageStage';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

/** 和輸出時用一樣的明暗換算，預覽才會和結果相同。 */
const LIGHT = '0.299 0.587 0.114 0 0';

/** 整份 PDF 去掉顏色。 */
export function PdfGray() {
  const editor = usePdfEditor();
  const { source, page, loading, saving, status, error } = editor;
  const busy = loading || saving;

  function download({ file, preview }: PdfSource, deliver?: Deliver) {
    void editor.download({ file, preview }, {
      suffix: 'gray', failed: '無法把這份 PDF 轉成灰階', deliver,
      done: ({ gray }) => {
        if (!gray?.changed) return '已下載。這份 PDF 本來就沒有顏色';
        const notes = [
          ...(gray.covered ? [`有 ${gray.covered} 頁的圖片不能直接換色，改成蓋上一層去色`] : []),
          ...(gray.notes ? [`有 ${gray.notes} 頁的註解還有顏色`] : []),
        ];
        return ['已下載，看起來和印出來都是灰階', ...notes].join('；');
      },
    }, () => ({ type: 'gray', file }));
  }

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${source.preview.pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file)} />
      {source && (
        <section className="panel pdf-editor pdf-gray" aria-label="轉成灰階後的樣子" aria-busy={busy}>
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，修改後簽章會失效。</p>}
          <svg width="0" height="0" aria-hidden="true" className="pdf-gray__filter">
            <filter id="pdf-gray-light" colorInterpolationFilters="sRGB">
              <feColorMatrix values={`${LIGHT} ${LIGHT} ${LIGHT} 0 0 0 1 0`} />
            </filter>
          </svg>
          <PdfPageStage preview={source.preview} page={page} disabled={busy} onPage={editor.setPage}>{() => null}</PdfPageStage>
          <p className="field__hint">文字還能選取和搜尋，照片不會變模糊；連結、書籤與表單都保留。</p>
        </section>
      )}
      {source || loading ? (
        <ActionBar error={error} progress={editor.progress}
          status={loading ? '正在讀取 PDF…' : saving ? '正在轉成灰階…' : status || '上面是轉好的樣子'}>
          {saving && <button type="button" className="btn btn--secondary" onClick={editor.cancel}>取消</button>}
          {source && <ContinueButton disabled={busy} onUse={(deliver) => download(source, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={busy} onClick={() => download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
