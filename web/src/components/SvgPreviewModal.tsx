import { useEffect, useState } from 'react';
import { formatBytes } from '../lib/format';
import { Modal } from './Modal';

interface SvgPreviewModalProps {
  fileName: string;
  original: File;
  cleanedUrl: string;
  cleanedBytes: number;
  onClose: () => void;
}

/** 以 <img> 顯示兩個版本：瀏覽器不會在圖片裡執行腳本或載入外部資源，原始檔也能安全預覽。 */
export function SvgPreviewModal({ fileName, original, cleanedUrl, cleanedBytes, onClose }: SvgPreviewModalProps) {
  const [showOriginal, setShowOriginal] = useState(false);
  const [originalUrl, setOriginalUrl] = useState<string | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(new Blob([original], { type: 'image/svg+xml' }));
    setOriginalUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [original]);

  return (
    <Modal title="清理前後比較" subtitle={fileName} closeLabel="關閉比較視窗" onClose={onClose}>
      <div className="svg-stage">
        {/* 兩張圖疊在同一位置，切換時不重新載入，細微差異才看得出來。 */}
        {originalUrl && (
          <img src={originalUrl} alt={`${fileName} 原始檔`} className="svg-stage__img" hidden={!showOriginal} />
        )}
        <img src={cleanedUrl} alt={`${fileName} 清理後`} className="svg-stage__img" hidden={showOriginal} />
      </div>
      <div className="svg-stage__switch" role="group" aria-label="顯示版本">
        <button
          type="button"
          className={`btn ${showOriginal ? 'btn--primary' : 'btn--secondary'}`}
          aria-pressed={showOriginal}
          onClick={() => setShowOriginal(true)}
        >
          原始檔 {formatBytes(original.size)}
        </button>
        <button
          type="button"
          className={`btn ${showOriginal ? 'btn--secondary' : 'btn--primary'}`}
          aria-pressed={!showOriginal}
          onClick={() => setShowOriginal(false)}
        >
          清理後 {formatBytes(cleanedBytes)}
        </button>
      </div>
    </Modal>
  );
}
