import { useEffect, useState, type ReactNode, type Ref } from 'react';
import type { Size } from '../lib/crop-box';
import type { PdfPreview } from '../lib/pdf-preview';

/** 頁面圖片的像素大小；`scale` 是一點（1/72 吋）幾個像素。 */
export interface PageOnStage extends Size { scale: number }

interface PdfPageStageProps {
  preview: PdfPreview;
  page: number;
  disabled?: boolean;
  /** 頁面圖片外層的元素，蓋上去的東西以它為準定位。 */
  stage?: Ref<HTMLDivElement>;
  /** 放大幾倍；超出時在框裡捲動。 */
  zoom?: number;
  onPage: (page: number) => void;
  /** 這一頁畫好了。 */
  onShow?: (page: number, size: PageOnStage) => void;
  /** 蓋在頁面上的內容。 */
  children: (page: PageOnStage) => ReactNode;
}
type Shown = PageOnStage & { preview: PdfPreview; page: number; url: string };

const DPI = 144;

/** 一次顯示一頁，可以翻頁或直接輸入頁碼。 */
export function PdfPageStage({ preview, page, disabled = false, stage, zoom = 1, onPage, onShow, children }: PdfPageStageProps) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [failed, setFailed] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  const { pageCount } = preview;
  const ready = shown?.preview === preview && shown.page === page ? shown : null;

  useEffect(() => {
    const controller = new AbortController();
    let url = '';
    setFailed(false);
    preview.image(page, { type: 'image/png', dpi: DPI, quality: 1 }, controller.signal)
      .then(({ blob, width, height, scale }) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setShown({ preview, page, url, width, height, scale });
        onShow?.(page, { width, height, scale });
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [preview, page]);

  function commit() {
    const wanted = Math.round(Number(typed));
    if (typed && wanted >= 1) onPage(Math.min(pageCount, wanted) - 1);
    setTyped(null);
  }

  return (
    <div className="pdf-stage">
      {pageCount > 1 && (
        <div className="page-turner">
          <button type="button" className="btn btn--secondary" disabled={disabled || page === 0} onClick={() => onPage(page - 1)}>上一頁</button>
          <label className="page-turner__jump">
            第 <input className="field__input" inputMode="numeric" aria-label={`頁碼，共 ${pageCount} 頁`} disabled={disabled} value={typed ?? page + 1}
              onChange={(event) => setTyped(event.currentTarget.value.replace(/\D/g, ''))}
              onFocus={(event) => event.currentTarget.select()} onBlur={commit}
              onKeyDown={(event) => { if (event.key === 'Enter') commit(); }} />／{pageCount} 頁
          </label>
          <button type="button" className="btn btn--secondary" disabled={disabled || page === pageCount - 1} onClick={() => onPage(page + 1)}>下一頁</button>
        </div>
      )}
      <div className={`pdf-stage__frame ${zoom > 1 ? 'pdf-stage__frame--zoomed' : ''}`}>
        {ready ? (
          <div ref={stage} className="pdf-stage__page" style={zoom > 1 ? { width: `calc(min(100%, 720px, ${ready.width}px) * ${zoom})`, maxWidth: 'none' } : undefined}>
            <img src={ready.url} width={ready.width} height={ready.height} alt={`第 ${page + 1} 頁`} draggable={false} />
            {children(ready)}
          </div>
        ) : (
          <p className="pdf-stage__empty" role="status" style={shown ? { aspectRatio: shown.width / shown.height } : undefined}>
            {failed ? '無法顯示這一頁' : '正在畫出頁面…'}
          </p>
        )}
      </div>
    </div>
  );
}
