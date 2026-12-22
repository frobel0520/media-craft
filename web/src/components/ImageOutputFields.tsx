import { useState } from 'react';
import type { ProcessOptions, SizeMode } from '../types';

const KB = 1024;
const DEFAULT_TARGET_BYTES = 500 * KB;
const LOSSLESS_FORMATS = ['image/png', 'image/bmp', 'image/x-icon'];
/** 這兩種格式沒有壓縮，或尺寸固定，指定大小沒有意義。 */
const NO_TARGET_FORMATS = ['image/bmp', 'image/x-icon'];

const SIZE_MODES: ReadonlyArray<{ id: SizeMode; label: string }> = [
  { id: 'original', label: '維持原尺寸' },
  { id: 'longest', label: '指定長邊' },
  { id: 'width', label: '指定寬度' },
  { id: 'height', label: '指定高度' },
  { id: 'percent', label: '依百分比縮小' },
];
const COMMON_SIDES = [800, 1280, 1920, 2560];

/** 指定大小只對能調整品質或尺寸的格式有效。 */
export function supportsTarget(options: Pick<ProcessOptions, 'outputFormat'>): boolean {
  return !NO_TARGET_FORMATS.includes(options.outputFormat);
}

interface NumberFieldProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  suggestions?: readonly number[];
  hint?: string;
  onChange: (value: number) => void;
}

function NumberField({ id, label, value, min, max, suggestions, hint, onChange }: NumberFieldProps) {
  // 輸入途中可能是空白或超出範圍，離開欄位時才修正。
  const [text, setText] = useState(String(value));
  const parsed = text.trim() ? Math.round(Number(text)) : NaN;
  const usable = parsed >= min && parsed <= max;
  const commit = () => {
    const next = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : value;
    setText(String(next));
    if (next !== value) onChange(next);
  };
  return (
    <div className="field">
      <label htmlFor={id} className="field__label">{label}</label>
      <input id={id} className="field__input" type="number" inputMode="numeric" min={min} max={max} value={text}
        aria-invalid={!usable} aria-describedby={hint ? `${id}-hint` : undefined} list={suggestions && `${id}-list`}
        onChange={(event) => {
          setText(event.target.value);
          const next = Math.round(Number(event.target.value));
          if (event.target.value.trim() && next >= min && next <= max) onChange(next);
        }}
        onBlur={commit} />
      {suggestions && (
        <datalist id={`${id}-list`}>
          {suggestions.map((side) => <option key={side} value={side} />)}
        </datalist>
      )}
      {hint && <span className="field__hint" id={`${id}-hint`}>{hint}</span>}
    </div>
  );
}

interface ImageOutputFieldsProps {
  options: ProcessOptions;
  onChange: (change: Partial<ProcessOptions>) => void;
}

/** 圖片輸出的品質、檔案大小與尺寸設定。 */
export function ImageOutputFields({ options, onChange }: ImageOutputFieldsProps) {
  const lossless = LOSSLESS_FORMATS.includes(options.outputFormat);
  const limited = supportsTarget(options) && options.targetBytes !== null;
  const percent = options.sizeMode === 'percent';

  return (
    <>
      <div className="field">
        <label htmlFor="compress-by" className="field__label">壓縮方式</label>
        <select id="compress-by" className="field__input" disabled={!supportsTarget(options)}
          value={limited ? 'target' : 'quality'}
          onChange={(event) => onChange({ targetBytes: event.target.value === 'target' ? DEFAULT_TARGET_BYTES : null })}>
          <option value="quality">{lossless ? '無損' : '指定品質'}</option>
          <option value="target">限制檔案大小</option>
        </select>
      </div>

      {limited ? (
        <NumberField id="target-size" label="每張上限（KB）" min={5} max={100 * KB} value={options.targetBytes! / KB}
          hint={lossless ? '超過時縮小尺寸' : '先降低品質，還是太大才縮小尺寸'}
          onChange={(kb) => onChange({ targetBytes: kb * KB })} />
      ) : !lossless && (
        <div className="field">
          <label htmlFor="quality-range" className="field__label">壓縮品質：{options.quality}%</label>
          <input id="quality-range" type="range" min={10} max={100} step={1} value={options.quality}
            onChange={(event) => onChange({ quality: Number(event.target.value) })} />
        </div>
      )}

      <div className="field">
        <label htmlFor="size-mode" className="field__label">輸出尺寸</label>
        <select id="size-mode" className="field__input" value={options.sizeMode}
          onChange={(event) => {
            const sizeMode = event.target.value as SizeMode;
            // 像素和百分比的數字不能互通，換單位時給新的預設值。
            const keepValue = options.sizeMode !== 'original' && percent === (sizeMode === 'percent');
            onChange({ sizeMode, sizeValue: keepValue ? options.sizeValue : sizeMode === 'percent' ? 50 : 1920 });
          }}>
          {SIZE_MODES.map((mode) => <option key={mode.id} value={mode.id}>{mode.label}</option>)}
        </select>
      </div>

      {options.sizeMode !== 'original' && (
        <NumberField key={percent ? 'percent' : 'px'} id="size-value" label={percent ? '縮小到（%）' : '像素（px）'}
          min={1} max={percent ? 100 : 16384} value={options.sizeValue} suggestions={percent ? undefined : COMMON_SIDES}
          hint={percent ? undefined : '原圖較小時不放大，SVG 除外'}
          onChange={(sizeValue) => onChange({ sizeValue })} />
      )}
    </>
  );
}
