import { COLOR_PRESETS, isSameColor, signed, warmthLabel, type ColorAdjustment } from '../lib/adjust-color';
import { moveRadio } from './ModeSwitch';

const SLIDERS = [
  { id: 'brightness', label: '亮度', shown: signed }, { id: 'contrast', label: '對比', shown: signed },
  { id: 'saturation', label: '飽和度', shown: signed }, { id: 'warmth', label: '色溫', shown: warmthLabel },
] as const;

interface ColorFieldsProps {
  value: ColorAdjustment;
  disabled?: boolean;
  onChange: (change: Partial<ColorAdjustment>) => void;
}

/** 調色的風格與滑桿；圖片與影片共用。 */
export function ColorFields({ value, disabled, onChange }: ColorFieldsProps) {
  const custom = !COLOR_PRESETS.some((each) => isSameColor(each, value));
  return (
    <>
      <div className="transform-toolbar" role="radiogroup" aria-label="調色風格" onKeyDown={moveRadio}>
        {COLOR_PRESETS.map(({ label, ...preset }, index) => {
          const on = isSameColor(preset, value);
          return (
            <button key={label} type="button" role="radio" aria-checked={on} tabIndex={on || (custom && index === 0) ? 0 : -1} disabled={disabled}
              className={`btn btn--secondary btn--compact ${on ? 'btn--active' : ''}`} onClick={() => onChange(preset)}>{label}</button>
          );
        })}
      </div>
      {SLIDERS.map(({ id, label, shown }) => (
        <label key={id} className="field">
          <span className="field__label">{label}：{shown(value[id])}</span>
          <input type="range" min={-100} max={100} value={value[id]} disabled={disabled}
            onChange={(event) => onChange({ [id]: event.currentTarget.valueAsNumber })} />
        </label>
      ))}
    </>
  );
}
