import { useEffect, useRef, useState } from 'react';
import { drawPlan } from '../lib/draw-plan';
import { useDrawableUrl } from '../lib/drawable-url';
import { formatBytes, formatSavings } from '../lib/format';
import { formatName } from '../lib/image-encoders';
import { planOutput } from '../lib/image-file';
import { describeTags } from '../lib/metadata-labels';
import type { ImageTask } from '../types';
import { Modal } from './Modal';

interface CompareModalProps {
  task: ImageTask;
  onClose: () => void;
  onDownload: (task: ImageTask) => void;
}

/** 原圖。裁切、旋轉或翻轉過的，要畫成和輸出一樣的範圍與方向，兩邊才對得起來。 */
function BeforeImage({ task }: { task: ImageTask }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { url } = useDrawableUrl(task.file, task.previewUrl);
  const { output, processedWith } = task;
  const options = processedWith?.options;
  const crop = processedWith?.crop ?? null;
  const moved = options?.mode === 'compress'
    && (crop || options.cropRatio !== 'original' || options.rotate !== 0 || options.flipH || options.flipV);

  useEffect(() => {
    if (!moved || !url || !output || !options) return;
    let stopped = false;
    const image = new Image();
    image.src = url;
    image.decode().then(() => {
      const ctx = canvas.current?.getContext('2d');
      if (stopped || !ctx) return;
      ctx.canvas.width = output.width;
      ctx.canvas.height = output.height;
      drawPlan(ctx, image, planOutput(image.naturalWidth, image.naturalHeight, options, { crop }), options);
    }, () => { /* 畫不出原圖時留白，處理後的圖仍看得到。 */ });
    return () => { stopped = true; };
  }, [moved, url, output, options, crop]);

  return moved
    ? <canvas ref={canvas} role="img" aria-label="原始圖片" className="compare-stage__img" />
    : <img src={task.previewUrl} alt="原始圖片" className="compare-stage__img" />;
}

export function CompareModal({ task, onClose, onDownload }: CompareModalProps) {
  const [split, setSplit] = useState(50);

  if (!task.output) return null;
  const { output, beforeReport } = task;
  const savings = formatSavings(task.file.size, output.byteLength);

  return (
    <Modal title="處理前後比較" subtitle={output.fileName} closeLabel="關閉比較視窗" onClose={onClose}>
      <div className="compare-stage">
        <img src={output.url} alt="處理後圖片" className="compare-stage__img" />
        <div
          className="compare-stage__before"
          style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
        >
          <BeforeImage task={task} />
        </div>
        <div className="compare-stage__divider" style={{ left: `${split}%` }} aria-hidden="true" />
        <span className="compare-pill compare-pill--left">原圖 · {formatBytes(task.file.size)}</span>
        <span className="compare-pill compare-pill--right">
          處理後 · {formatBytes(output.byteLength)} （{savings.label}）
        </span>
      </div>

      <div className="compare-slider-row">
        <label htmlFor="compare-range" className="compare-slider-row__label">
          比較位置（{split}%）
        </label>
        <input
          id="compare-range"
          type="range"
          min={0}
          max={100}
          value={split}
          onChange={(e) => setSplit(Number(e.target.value))}
        />
      </div>

      <div className="compare-meta-grid">
        <div className="meta-box">
          <span className="meta-box__label">尺寸</span>
          <strong className="meta-box__val">
            {beforeReport?.width ?? '?'} × {beforeReport?.height ?? '?'} → {output.width} × {output.height}
          </strong>
        </div>
        <div className="meta-box">
          <span className="meta-box__label">隱私資訊</span>
          <strong className="meta-box__val">
            {beforeReport && beforeReport.tagsFound.length > 0
              ? `已清除：${describeTags(beforeReport.tagsFound)}`
              : '原圖沒有隱私資訊'}
          </strong>
        </div>
        <div className="meta-box">
          <span className="meta-box__label">處理時間</span>
          <strong className="meta-box__val">{(output.durationMs / 1000).toFixed(2)} 秒</strong>
        </div>
      </div>

      <footer className="modal__foot">
        <button type="button" className="btn btn--secondary" onClick={onClose}>
          關閉
        </button>
        <button type="button" className="btn btn--primary" onClick={() => onDownload(task)}>
          下載 {formatName(output.blob.type)}
        </button>
      </footer>
    </Modal>
  );
}
