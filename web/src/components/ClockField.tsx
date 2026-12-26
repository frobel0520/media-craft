import { useState } from 'react';
import { readClock, showClock } from '../lib/subtitle-file';

const CLOCK = /^\s*(?:(?:\d{1,2}:)?\d{1,3}:)?\d{1,2}(?:[.,]\d{1,3})?\s*$/;

interface ClockFieldProps {
  label: string;
  value: number;
  disabled?: boolean;
  onChange: (sec: number) => void;
}

/** 「時:分:秒」的時間；只打「1:23」也可以。看不懂的內容在離開欄位時還原。 */
export function ClockField({ label, value, disabled, onChange }: ClockFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? showClock(value);
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      <input className="field__input" type="text" autoComplete="off" value={text} disabled={disabled} aria-invalid={!CLOCK.test(text)}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setDraft(next);
          if (CLOCK.test(next)) onChange(readClock(next));
        }}
        onBlur={() => setDraft(null)} />
    </label>
  );
}
