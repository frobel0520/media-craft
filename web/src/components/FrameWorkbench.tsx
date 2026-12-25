import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { drawFrame, frameLayout, renderFrame, type FrameOptions } from '../lib/frame';
import { ColorField } from './ColorField';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { ImageBatch } from './ImageBatch';
import { ModeSwitch } from './ModeSwitch';
import { useEntryMode } from './ToolPane';

const MODES = [
  { id: 'rounded', title: '圓角', desc: '四個角變圓，外面是透明的' },
  { id: 'circle', title: '圓形', desc: '適合頭像與大頭貼' },
  { id: 'border', title: '邊框', desc: '加上白邊或彩色外框' },
  { id: 'card', title: '背景與陰影', desc: '讓截圖與商品照更好看' },
  { id: 'pad', title: '補成方形', desc: '不裁切，補成 1:1 或其他比例' },
] as const;
type Mode = (typeof MODES)[number]['id'];

const BACKGROUNDS = [
  { id: 'none', label: '透明' }, { id: 'color', label: '單一顏色' }, { id: 'gradient', label: '漸層' },
] as const;
/** 補比例時才有：用圖片自己的模糊畫面。 */
const BLUR = { id: 'blur', label: '模糊的圖片' } as const;

const RATIOS = [
  { value: 1, label: '1:1 正方形' }, { value: 4 / 5, label: '4:5 直式貼文' }, { value: 3 / 4, label: '3:4 直式' }, { value: 2 / 3, label: '2:3 直式' },
  { value: 9 / 16, label: '9:16 限時動態' }, { value: 4 / 3, label: '4:3' }, { value: 3 / 2, label: '3:2' }, { value: 16 / 9, label: '16:9 寬螢幕' },
] as const;

const SHADOWS = [
  { id: 'none', label: '沒有' }, { id: 'soft', label: '淡' }, { id: 'strong', label: '明顯' },
] as const;

const SIZES = [
  { value: 0, label: '原本大小' }, { value: 2048, label: '2048 px' }, { value: 1080, label: '1080 px' }, { value: 512, label: '512 px' },
] as const;

type Settings = Omit<FrameOptions, 'circle' | 'background' | 'blur'> & {
  background: (typeof BACKGROUNDS)[number]['id'] | 'blur';
  colors: readonly [string, string];
};

const PLAIN: Settings = {
  focus: 50, radius: 0, border: 0, borderColor: '#ffffff', padding: 0, ratio: 0, background: 'none', colors: ['#5b8def', '#b06ab3'], shadow: 'none', maxSide: 0,
};
/** 每一種樣式各自記住調整過的設定，切換比較時不必重來。 */
const PRESETS: Record<Mode, Settings> = {
  rounded: { ...PLAIN, radius: 8 },
  circle: PLAIN,
  border: { ...PLAIN, border: 4 },
  card: { ...PLAIN, radius: 3, padding: 8, background: 'gradient', shadow: 'soft' },
  pad: { ...PLAIN, ratio: 1, background: 'blur', colors: ['#ffffff', '#b06ab3'] },
};

const FIELD_NAMES = {
  ratio: '比例', focus: '取景位置', radius: '圓角', border: '邊框', padding: '留白', background: '背景', shadow: '陰影', size: '尺寸',
} as const;
type Field = keyof typeof FIELD_NAMES;
/** 收起來的欄位各自看哪一個設定，用來說明改過哪些。 */
const WATCHED: Partial<Record<Field, keyof Settings>> = {
  radius: 'radius', border: 'border', padding: 'padding', background: 'background', shadow: 'shadow', size: 'maxSide',
};

/** 選了樣式之後直接顯示的欄位。 */
const MAIN: Record<Mode, readonly Field[]> = {
  rounded: ['radius'], circle: ['focus'], border: ['border'], card: ['background', 'shadow'], pad: ['ratio', 'background'],
};
const REST: Record<Mode, readonly Field[]> = {
  rounded: ['border', 'background', 'padding', 'shadow', 'size'],
  circle: ['border', 'background', 'padding', 'shadow', 'size'],
  border: ['radius', 'background', 'padding', 'shadow', 'size'],
  card: ['padding', 'radius', 'border', 'size'],
  pad: ['padding', 'size'],
};

function drawPreview(canvas: HTMLCanvasElement, base: OffscreenCanvas, options: FrameOptions | null) {
  const context = canvas.getContext('2d');
  if (!context || !options) return;
  const layout = frameLayout(base.width, base.height, options);
  canvas.width = layout.width;
  canvas.height = layout.height;
  drawFrame(context, base, layout, options);
}

export default function FrameWorkbench() {
  const [mode, setMode] = useState<Mode>('rounded');
  const [settings, setSettings] = useState(PRESETS);
  const [locked, setLocked] = useState(false);
  const current = settings[mode];
  const pad = mode === 'pad';
  const options = useMemo<FrameOptions>(() => {
    const { background, colors, ...rest } = current;
    return { ...rest, circle: mode === 'circle', blur: background === 'blur', background: { none: [], blur: [], color: [colors[0]], gradient: colors }[background] };
  }, [current, mode]);
  useEntryMode(MODES, locked, setMode);

  function change(patch: Partial<Settings>) {
    setSettings({ ...settings, [mode]: { ...current, ...patch } });
  }

  const slider = (label: string, key: 'focus' | 'radius' | 'border' | 'padding', max: number, disabled: boolean, step = 1) => (
    <label className="field">
      <span className="field__label">{label}</span>
      <input type="range" min={0} max={max} step={step} value={current[key]} disabled={disabled}
        onChange={(event) => change({ [key]: event.currentTarget.valueAsNumber })} />
    </label>
  );

  /** 每一組欄位；選的樣式決定哪幾組直接顯示，其餘收在「其他調整」。 */
  const drawFields = (busy: boolean): Record<Field, ReactNode> => ({
    ratio: (
      <label className="field">
        <span className="field__label">比例</span>
        <select className="field__input" value={current.ratio} disabled={busy} onChange={(event) => change({ ratio: Number(event.currentTarget.value) })}>
          {RATIOS.map(({ value, label }) => <option key={label} value={value}>{label}</option>)}
        </select>
      </label>
    ),
    focus: slider('取景位置：直式由上到下，橫式由左到右', 'focus', 100, busy),
    radius: slider(`圓角：${current.radius ? `短邊的 ${current.radius}%` : '沒有'}`, 'radius', 50, busy),
    border: (
      <>
        {slider(`邊框粗細：${current.border ? `短邊的 ${current.border}%` : '沒有'}`, 'border', 20, busy, 0.5)}
        {current.border > 0 && (
          <ColorField id="frame-border-color" label="邊框顏色" value={current.borderColor} disabled={busy} onChange={(borderColor) => change({ borderColor })} />
        )}
      </>
    ),
    padding: slider(`${pad ? '四周多留一點' : '四周留白'}：${current.padding ? `短邊的 ${current.padding}%` : '沒有'}`, 'padding', 40, busy),
    background: (
      <>
        <label className="field">
          <span className="field__label">背景</span>
          <select className="field__input" value={current.background} disabled={busy}
            onChange={(event) => change({ background: event.currentTarget.value as Settings['background'] })}>
            {(pad ? [BLUR, ...BACKGROUNDS] : BACKGROUNDS).map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        {(current.background === 'color' || current.background === 'gradient') && (
          <ColorField id="frame-color" label={current.background === 'gradient' ? '左上的顏色' : '背景顏色'} value={current.colors[0]} disabled={busy}
            onChange={(color) => change({ colors: [color, current.colors[1]] })} />
        )}
        {current.background === 'gradient' && (
          <ColorField id="frame-color-end" label="右下的顏色" value={current.colors[1]} disabled={busy}
            onChange={(color) => change({ colors: [current.colors[0], color] })} />
        )}
      </>
    ),
    shadow: (
      <label className="field">
        <span className="field__label">陰影</span>
        <select className="field__input" value={current.shadow} disabled={busy}
          onChange={(event) => change({ shadow: event.currentTarget.value as Settings['shadow'] })}>
          {SHADOWS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
    ),
    size: (
      <label className="field">
        <span className="field__label">最長邊</span>
        <select className="field__input" value={current.maxSide} disabled={busy} onChange={(event) => change({ maxSide: Number(event.currentTarget.value) })}>
          {SIZES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
    ),
  });
  const rest = REST[mode];
  const changed = rest.filter((key) => current[WATCHED[key]!] !== PRESETS[mode][WATCHED[key]!]);
  const restSummary = `${changed.length ? '已改：' : ''}${(changed.length ? changed : rest).map((key) => FIELD_NAMES[key]).join('、')}`;

  return (
    <ImageBatch hero={<Hero tool="frame" mode={mode}>一次替多張圖片加上圓角、邊框、背景或陰影，裁成圓形頭像，或不裁切補成正方形。</Hero>} what="外框"
      options={options} preview={drawPreview} render={renderFrame} zipName="framed-images.zip" onBusy={setLocked}
      fields={(busy) => {
        const fields = drawFields(busy);
        return <>
          <ModeSwitch label="樣式" modes={MODES} value={mode} disabled={busy} onChange={setMode} />
          <div className="field-grid">{MAIN[mode].map((key) => <Fragment key={key}>{fields[key]}</Fragment>)}</div>
          {pad && <p className="field__hint">整張圖片都會留著，只在比較短的那兩邊補滿；想切掉多出來的部分，請用「裁切圖片」。</p>}
          <div className="fold-list">
            <Fold title="其他調整" value={restSummary}>
              <div className="field-grid">{rest.map((key) => <Fragment key={key}>{fields[key]}</Fragment>)}</div>
              {(!pad || current.background === 'none') && <p className="field__hint">背景是透明時會存成 PNG（原本是 WebP 的仍存 WebP），照片的檔案會變大；想要小一點，可以選最長邊或加上背景顏色。</p>}
            </Fold>
          </div>
        </>;
      }} />
  );
}
