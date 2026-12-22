import { useEffect, useRef, useState } from 'react';
import { formatBytes } from '../lib/format';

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
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(new Blob([original], { type: 'image/svg+xml' }));
    setOriginalUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [original]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previous?.focus();
    };
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="svg-preview-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal">
        <header className="modal__head">
          <div>
            <h2 id="svg-preview-title" className="modal__title">
              清理前後比對
            </h2>
            <p className="modal__sub">{fileName}</p>
          </div>
          <button ref={closeRef} type="button" className="btn btn--ghost modal__close" onClick={onClose} aria-label="關閉比對視窗">
            ✕
          </button>
        </header>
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
      </div>
    </div>
  );
}
