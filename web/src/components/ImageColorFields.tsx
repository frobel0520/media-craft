import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { adjustCanvas, COLOR_PRESETS, describeAdjustment, isSameColor, type ColorAdjustment } from '../lib/adjust-color';
import { drawPlan } from '../lib/draw-plan';
import { useDrawableUrl } from '../lib/drawable-url';
import { planOutput } from '../lib/image-file';
import type { ImageTask, ProcessOptions } from '../types';
import { Fold } from './Fold';
import { moveRadio } from './ModeSwitch';
import { SplitCompare } from './SplitCompare';

const SLIDERS = [{ id: 'brightness', label: '亮度' }, { id: 'contrast', label: '對比' }, { id: 'saturation', label: '飽和度' }] as const;
/** 預覽的最長邊，拖曳滑桿時才跟得上。 */
const PREVIEW_SIDE = 800;

const signed = (value: number) => (value > 0 ? `+${value}` : String(value).replace('-', '−'));

/** 一張圖片調色前後的比較；裁切與旋轉照目前的設定。 */
function ColorPreview({ task, options }: { task: ImageTask; options: ProcessOptions }) {
  const before = useRef<HTMLCanvasElement>(null);
  const after = useRef<HTMLCanvasElement>(null);
  const { url, error } = useDrawableUrl(task.file, task.previewUrl);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(false);
  const { crop } = task;
  const { brightness, contrast, saturation, cropRatio, rotate, flipH, flipV } = options;

  useEffect(() => {
    if (!url) return;
    let stopped = false;
    const next = new Image();
    next.src = url;
    next.decode().then(() => !stopped && setImage(next), () => !stopped && setFailed(true));
    return () => { stopped = true; };
  }, [url]);

  useLayoutEffect(() => {
    const ctx = before.current?.getContext('2d');
    if (!image || !ctx) return;
    const plan = planOutput(image.naturalWidth, image.naturalHeight, {
      outputFormat: 'image/png', sizeMode: 'longest', sizeValue: PREVIEW_SIDE, cropRatio, rotate,
    }, { crop });
    // 固定尺寸的裁切（例如證件照）不受最長邊限制，這裡一起縮小。
    const scale = Math.min(1, PREVIEW_SIDE / Math.max(plan.width, plan.height));
    ctx.canvas.width = Math.max(1, Math.round(plan.width * scale));
    ctx.canvas.height = Math.max(1, Math.round(plan.height * scale));
    drawPlan(ctx, image, plan, { rotate, flipH, flipV });
  }, [image, crop, cropRatio, rotate, flipH, flipV]);

  useLayoutEffect(() => {
    const ctx = after.current?.getContext('2d', { willReadFrequently: true });
    if (!image || !ctx || !before.current) return;
    ctx.canvas.width = before.current.width;
    ctx.canvas.height = before.current.height;
    ctx.drawImage(before.current, 0, 0);
    adjustCanvas(ctx, { brightness, contrast, saturation });
  }, [image, crop, cropRatio, rotate, flipH, flipV, brightness, contrast, saturation]);

  if (error || failed) return <p className="field__hint" role="status">{error ?? '這張圖片無法預覽'}</p>;
  return (
    <SplitCompare beforeLabel="原圖" afterLabel="調色後"
      before={<canvas ref={before} role="img" aria-label="原圖" className="compare-stage__img" />}
      after={<canvas ref={after} role="img" aria-label="調色後的圖片" className="compare-stage__img" />} />
  );
}

interface ImageColorFieldsProps {
  options: ProcessOptions;
  tasks: readonly ImageTask[];
  open: boolean;
  onChange: (change: Partial<ColorAdjustment>) => void;
}

/** 整批圖片的亮度、對比與飽和度，直接看得到效果。 */
export function ImageColorFields({ options, tasks, open, onChange }: ImageColorFieldsProps) {
  /** 展開之後才讀圖片；沒有要調色的人不必多花時間。 */
  const [shown, setShown] = useState(open);
  const [chosen, setChosen] = useState('');
  const task = tasks.find(({ id }) => id === chosen) ?? tasks[0];
  return (
    <Fold title="調色" value={describeAdjustment(options)} open={open} onToggle={setShown}>
      <div className="image-color">
        <div className="image-color__fields">
          <div className="transform-toolbar" role="radiogroup" aria-label="調色風格" onKeyDown={moveRadio}>
            {COLOR_PRESETS.map(({ label, ...preset }, index) => {
              const on = isSameColor(preset, options);
              const custom = !COLOR_PRESETS.some((each) => isSameColor(each, options));
              return (
                <button key={label} type="button" role="radio" aria-checked={on} tabIndex={on || (custom && index === 0) ? 0 : -1}
                  className={`btn btn--secondary btn--compact ${on ? 'btn--active' : ''}`} onClick={() => onChange(preset)}>{label}</button>
              );
            })}
          </div>
          {SLIDERS.map(({ id, label }) => (
            <label key={id} className="field">
              <span className="field__label">{label}：{signed(options[id])}</span>
              <input type="range" min={-100} max={100} value={options[id]} onChange={(event) => onChange({ [id]: event.currentTarget.valueAsNumber })} />
            </label>
          ))}
        </div>
        <div className="image-color__preview">
          {!task ? <p className="field__hint">加入圖片後，這裡會顯示調色前後的比較。</p> : (
            <>
              {tasks.length > 1 && (
                <label className="field">
                  <span className="field__label">預覽哪一張（設定會套用到全部）</span>
                  <select className="field__input" value={task.id} onChange={(event) => setChosen(event.currentTarget.value)}>
                    {tasks.map(({ id, file }, index) => <option key={id} value={id}>{index + 1}. {file.name}</option>)}
                  </select>
                </label>
              )}
              {shown && <ColorPreview key={task.id} task={task} options={options} />}
            </>
          )}
        </div>
      </div>
    </Fold>
  );
}
