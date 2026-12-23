import { useId, useState, type ReactNode } from 'react';

interface SplitCompareProps {
  before: ReactNode;
  after: ReactNode;
  beforeLabel: string;
  afterLabel: string;
  /** 寬除以高。有傳就以整個寬度顯示、可以上下捲動，看得清楚文件的細節；沒傳就縮到整張看得見。 */
  aspect?: number;
}

/** 左邊處理前、右邊處理後，拖曳滑桿移動分界。兩邊的圖片用 `compare-stage__img`。 */
export function SplitCompare({ before, after, beforeLabel, afterLabel, aspect }: SplitCompareProps) {
  const [split, setSplit] = useState(50);
  const range = useId();
  return (
    <>
      <div className="compare-frame">
        <div className={`compare-stage ${aspect ? 'compare-stage--scroll' : ''}`} tabIndex={aspect ? 0 : undefined}
          role={aspect ? 'group' : undefined} aria-label={aspect ? '頁面，可上下捲動' : undefined}>
          <div className="compare-stage__content" style={{ aspectRatio: aspect }}>
            {after}
            <div className="compare-stage__before" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>{before}</div>
            <div className="compare-stage__divider" style={{ left: `${split}%` }} aria-hidden="true" />
          </div>
        </div>
        <div className="compare-pills">
          <span className="compare-pill">{beforeLabel}</span>
          <span className="compare-pill">{afterLabel}</span>
        </div>
      </div>
      <div className="compare-slider-row">
        <label htmlFor={range} className="compare-slider-row__label">比較位置（{split}%）</label>
        <input id={range} type="range" min={0} max={100} value={split} onChange={(event) => setSplit(Number(event.target.value))} />
      </div>
    </>
  );
}
