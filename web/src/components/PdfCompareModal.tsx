import { useEffect, useState } from 'react';
import { formatBytes, formatSavings } from '../lib/format';
import type { PdfPreview } from '../lib/pdf-preview';
import { Modal } from './Modal';
import { SplitCompare } from './SplitCompare';

interface PdfCompareModalProps {
  file: File;
  before: PdfPreview;
  output: Blob;
  onClose: () => void;
}
type Shown = { page: number; before: string; after: string; aspect: number };

/** 逐頁對照壓縮前後的畫質。 */
export function PdfCompareModal({ file, before, output, onClose }: PdfCompareModalProps) {
  const [after, setAfter] = useState<PdfPreview | null>(null);
  const [page, setPage] = useState(0);
  const [shown, setShown] = useState<Shown | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let closed = false;
    let opened: PdfPreview | null = null;
    import('../lib/pdf-preview')
      .then(({ openPdfPreview }) => openPdfPreview(new File([output], file.name), true))
      .then((preview) => {
        opened = preview;
        if (closed) preview.close();
        else setAfter(preview);
      })
      .catch(() => { if (!closed) setFailed(true); });
    return () => {
      closed = true;
      opened?.close();
    };
  }, [file, output]);

  useEffect(() => {
    if (!after) return;
    const controller = new AbortController();
    const urls: string[] = [];
    setFailed(false);
    // PNG 不會再失真，看到的差別都來自壓縮。
    const options = { type: 'image/png', dpi: 150, quality: 1 } as const;
    Promise.all([before.image(page, options, controller.signal), after.image(page, options, controller.signal)])
      .then(([original, compressed]) => {
        if (controller.signal.aborted) return;
        urls.push(URL.createObjectURL(original.blob), URL.createObjectURL(compressed.blob));
        setShown({ page, before: urls[0], after: urls[1], aspect: original.width / original.height });
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      setShown(null);
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [before, after, page]);

  return (
    <Modal title="壓縮前後比較" subtitle={file.name} closeLabel="關閉比較視窗" onClose={onClose}>
      {shown ? (
        <SplitCompare key={shown.page} aspect={shown.aspect}
          before={<img src={shown.before} alt={`第 ${shown.page + 1} 頁，壓縮前`} className="compare-stage__img" />}
          after={<img src={shown.after} alt={`第 ${shown.page + 1} 頁，壓縮後`} className="compare-stage__img" />}
          beforeLabel={`壓縮前 · ${formatBytes(file.size)}`}
          afterLabel={`壓縮後 · ${formatBytes(output.size)}（${formatSavings(file.size, output.size).label}）`} />
      ) : (
        <div className="compare-stage compare-stage--empty" role="status">{failed ? '無法顯示這一頁，下載的檔案不受影響' : '正在畫出頁面…'}</div>
      )}
      <footer className="modal__foot">
        {before.pageCount > 1 && (
          <div className="page-turner">
            <button type="button" className="btn btn--secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>上一頁</button>
            <span>第 {page + 1}／{before.pageCount} 頁</span>
            <button type="button" className="btn btn--secondary" disabled={page === before.pageCount - 1} onClick={() => setPage(page + 1)}>下一頁</button>
          </div>
        )}
        <button type="button" className="btn btn--primary" onClick={onClose}>關閉</button>
      </footer>
    </Modal>
  );
}
