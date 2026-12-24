import { useState } from 'react';

interface SecondsFieldProps {
  className: string;
  label: string;
  ariaLabel?: string;
  value: number | null;
  min: number;
  max: number;
  placeholder?: string;
  disabled?: boolean;
  onChange: (value: number | null) => void;
}

/** 可以有小數的秒數。離開欄位時才修正超出範圍的數字；有 placeholder 時可以留白。 */
export function SecondsField({ className, label, ariaLabel, value, min, max, placeholder, disabled, onChange }: SecondsFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? (value === null ? '' : String(value));
  const optional = placeholder !== undefined;
  const valid = text.trim() ? Number(text) >= min && Number(text) <= max : optional;
  return (
    <label className={className}>
      <span className="field__label">{label}</span>
      <input className="field__input" type="number" inputMode="decimal" min={min} max={max} step={0.1} value={text}
        placeholder={placeholder} disabled={disabled} aria-label={ariaLabel} aria-invalid={!valid}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setDraft(next);
          if (!next.trim()) {
            if (optional) onChange(null);
          } else if (Number(next) >= min && Number(next) <= max) onChange(Number(next));
        }}
        onBlur={() => {
          setDraft(null);
          if (draft?.trim() && !valid) onChange(Math.min(max, Math.max(min, Number(draft))));
        }} />
    </label>
  );
}
