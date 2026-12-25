import { useState } from 'react';

interface NumberFieldProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  suggestions?: readonly number[];
  hint?: string;
  /** 小數點後幾位；預設是整數。 */
  decimals?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}

/** 數字欄位。輸入途中可能是空白或超出範圍，離開欄位時才修正。 */
export function NumberField({ id, label, value, min, max, suggestions, hint, decimals = 0, disabled, onChange }: NumberFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(value);
  const parse = (input: string) => (input.trim() ? Number(Number(input).toFixed(decimals)) : NaN);
  const parsed = parse(text);
  return (
    <div className="field">
      <label htmlFor={id} className="field__label">{label}</label>
      <input id={id} className="field__input" type="number" inputMode={decimals ? 'decimal' : 'numeric'} min={min} max={max}
        step={decimals ? 0.1 : undefined} value={text} disabled={disabled}
        aria-invalid={!(parsed >= min && parsed <= max)} aria-describedby={hint ? `${id}-hint` : undefined}
        list={suggestions && `${id}-list`}
        onChange={(event) => {
          setDraft(event.target.value);
          const next = parse(event.target.value);
          if (next >= min && next <= max) onChange(next);
        }}
        onBlur={() => {
          setDraft(null);
          const next = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : value;
          if (next !== value) onChange(next);
        }} />
      {suggestions && (
        <datalist id={`${id}-list`}>
          {suggestions.map((side) => <option key={side} value={side} />)}
        </datalist>
      )}
      {hint && <span className="field__hint" id={`${id}-hint`}>{hint}</span>}
    </div>
  );
}
