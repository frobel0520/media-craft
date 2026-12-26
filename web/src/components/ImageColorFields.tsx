import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { drawPlan } from '../lib/draw-plan';
import { useDrawableUrl } from '../lib/drawable-url';
import { planOutput } from '../lib/image-file';
import { applyLook, type PictureLook } from '../lib/picture-look';
import { SKETCH_STYLES } from '../lib/sketch';
import type { ImageTask, ProcessOptions } from '../types';
import { ColorFields } from './ColorFields';
import { Fold, type FoldProps } from './Fold';
import { moveRadio } from './ModeSwitch';
import { SplitCompare } from './SplitCompare';

/** 預覽的最長邊，拖曳滑桿時才跟得上。 */
const PREVIEW_SIDE = 800;

/** 一張圖片調色前後的比較；裁切與旋轉照目前的設定。 */
function ColorPreview({ task, options }: { task: ImageTask; options: ProcessOptions }) {
  const before = useRef<HTMLCanvasElement>(null);
  const after = useRef<HTMLCanvasElement>(null);
  const { url, error } = useDrawableUrl(task.file, task.previewUrl);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(false);
  const { crop } = task;
  const { brightness, contrast, saturation, warmth, sharpen, vignette, negative, sketch, sketchDepth, cropRatio, rotate, flipH, flipV } = options;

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
    applyLook(ctx, { brightness, contrast, saturation, warmth, sharpen, vignette, negative, sketch, sketchDepth });
  }, [image, crop, cropRatio, rotate, flipH, flipV, brightness, contrast, saturation, warmth, sharpen, vignette, negative, sketch, sketchDepth]);

  const shown = sketch === 'none' ? '調色後' : '素描';
  if (error || failed) return <p className="field__hint" role="status">{error ?? '這張圖片無法預覽'}</p>;
  return (
    <SplitCompare beforeLabel="原圖" afterLabel={shown}
      before={<canvas ref={before} role="img" aria-label="原圖" className="compare-stage__img" />}
      after={<canvas ref={after} role="img" aria-label={`${shown}的圖片`} className="compare-stage__img" />} />
  );
}

type LookFoldProps = Omit<FoldProps, 'onToggle'> & {
  options: ProcessOptions;
  tasks: readonly ImageTask[];
};

type LookFieldsProps = Omit<LookFoldProps, 'children'> & { onChange: (change: Partial<PictureLook>) => void };

/** 左邊是滑桿，右邊直接看得到效果。 */
function LookFold({ options, tasks, open = false, children, ...fold }: LookFoldProps) {
  /** 展開之後才讀圖片；沒有要調色的人不必多花時間。 */
  const [shown, setShown] = useState(open);
  const [chosen, setChosen] = useState('');
  const task = tasks.find(({ id }) => id === chosen) ?? tasks[0];
  return (
    <Fold {...fold} open={open} onToggle={setShown}>
      <div className="image-color">
        <div className="image-color__fields">
          {tasks.length > 1 && (
            <label className="field">
              <span className="field__label">預覽哪一張（設定會套用到全部）</span>
              <select className="field__input" value={task!.id} onChange={(event) => setChosen(event.currentTarget.value)}>
                {tasks.map(({ id, file }, index) => <option key={id} value={id}>{index + 1}. {file.name}</option>)}
              </select>
            </label>
          )}
          {children}
        </div>
        {task && shown && <div className="image-color__preview"><ColorPreview key={task.id} task={task} options={options} /></div>}
      </div>
    </Fold>
  );
}

const Slider = ({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) => (
  <label className="field">
    <span className="field__label">{label}：{value}</span>
    <input type="range" min={0} max={100} value={value} onChange={(event) => onChange(event.currentTarget.valueAsNumber)} />
  </label>
);

/** 整批圖片的調色。 */
export function ImageColorFields({ onChange, ...props }: LookFieldsProps) {
  const { options } = props;
  return (
    <LookFold {...props}>
      <ColorFields value={options} onChange={onChange} />
      <Slider label="暗角" value={options.vignette} onChange={(vignette) => onChange({ vignette })} />
      <label className="checkbox-row">
        <input type="checkbox" checked={options.negative} onChange={(event) => onChange({ negative: event.currentTarget.checked })} />
        <span>負片（顏色全部相反）</span>
      </label>
    </LookFold>
  );
}

/** 整批圖片的銳利度。 */
export function ImageSharpenFields({ onChange, ...props }: LookFieldsProps) {
  return (
    <LookFold {...props}>
      <Slider label="銳利度" value={props.options.sharpen} onChange={(sharpen) => onChange({ sharpen })} />
    </LookFold>
  );
}

/** 整批圖片畫成素描。 */
export function ImageSketchFields({ onChange, ...props }: LookFieldsProps) {
  const { sketch, sketchDepth } = props.options;
  return (
    <LookFold {...props}>
      <div className="transform-toolbar" role="radiogroup" aria-label="素描風格" onKeyDown={moveRadio}>
        {SKETCH_STYLES.map(({ id, label }) => (
          <button key={id} type="button" role="radio" aria-checked={id === sketch} tabIndex={id === sketch ? 0 : -1}
            className={`btn btn--secondary btn--compact ${id === sketch ? 'btn--active' : ''}`} onClick={() => onChange({ sketch: id })}>{label}</button>
        ))}
      </div>
      {sketch !== 'none' && <Slider label="濃淡" value={sketchDepth} onChange={(next) => onChange({ sketchDepth: next })} />}
    </LookFold>
  );
}
