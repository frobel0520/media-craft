import type { MosaicLevel, RedactFill } from '../lib/redact';
import { ColorField } from './ColorField';

export type RedactStyle = 'black' | 'white' | 'custom' | MosaicLevel;

const STYLES: ReadonlyArray<{ id: RedactStyle; label: string }> = [
  { id: 'black', label: '黑色色塊' },
  { id: 'white', label: '白色色塊' },
  { id: 'custom', label: '自訂顏色色塊' },
  { id: 'fine', label: '馬賽克（細）' },
  { id: 'medium', label: '馬賽克（中）' },
  { id: 'coarse', label: '馬賽克（粗）' },
];
const SOLID: Partial<Record<RedactStyle, string>> = { black: '#000000', white: '#ffffff' };
export const DEFAULT_CUSTOM_COLOR = '#1a73e8';

const isMosaic = (style: RedactStyle): style is MosaicLevel => style === 'fine' || style === 'medium' || style === 'coarse';

export const fillOf = (style: RedactStyle, color: string): RedactFill =>
  (isMosaic(style) ? { kind: 'mosaic', level: style } : { kind: 'color', color: SOLID[style] ?? color });

export const styleOf = (fill: RedactFill): RedactStyle => (fill.kind === 'mosaic' ? fill.level
  : fill.color === SOLID.black ? 'black' : fill.color === SOLID.white ? 'white' : 'custom');

interface RedactFillFieldsProps {
  id: string;
  label: string;
  style: RedactStyle;
  color: string;
  disabled: boolean;
  onChange: (style: RedactStyle, color: string) => void;
}

/** 用什麼遮：色塊或馬賽克。圖片與影片打碼共用。 */
export function RedactFillFields({ id, label, style, color, disabled, onChange }: RedactFillFieldsProps) {
  return (
    <>
      <label className="field">
        <span className="field__label">{label}</span>
        <select className="field__input" value={style} disabled={disabled} onChange={(event) => onChange(event.currentTarget.value as RedactStyle, color)}>
          {STYLES.map(({ id: value, label: name }) => <option key={value} value={value}>{name}</option>)}
        </select>
        {isMosaic(style) && <span className="field__hint">文字、號碼與條碼請用色塊，馬賽克有機會被還原。</span>}
      </label>
      {style === 'custom' && <ColorField id={id} label="顏色" value={color} disabled={disabled} onChange={(next) => onChange('custom', next)} />}
    </>
  );
}
