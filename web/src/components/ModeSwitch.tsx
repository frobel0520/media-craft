import type { KeyboardEvent } from 'react';

const STEPS: Record<string, number> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

/** 單選按鈕的鍵盤操作：方向鍵換選項，Home 與 End 到頭尾。放在 role="radiogroup" 的元素上。 */
export function moveRadio(event: KeyboardEvent<HTMLElement>): void {
  const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')];
  const current = radios.indexOf(event.target as HTMLButtonElement);
  if (current < 0) return;
  const step = STEPS[event.key];
  const next = step ? (current + step + radios.length) % radios.length : { Home: 0, End: radios.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  radios[next].focus();
  radios[next].click();
}

/** 依選項數量決定一列放幾個；兩個選項或排不滿的數量放兩欄。 */
function columnsFor(count: number): string {
  if (count === 3) return 'mode-switch--three';
  if (count === 4) return 'mode-switch--four';
  if (count === 5 || count === 10) return 'mode-switch--five';
  return count >= 8 ? 'mode-switch--eight' : '';
}

interface ModeSwitchProps<T extends string> {
  label: string;
  modes: ReadonlyArray<{ id: T; title: string; desc: string; disabled?: boolean }>;
  value: T;
  disabled?: boolean;
  onChange: (mode: T) => void;
}

/** 工具上方的模式選擇，例如「壓縮與轉檔／只清除隱私資訊」。 */
export function ModeSwitch<T extends string>({ label, modes, value, disabled = false, onChange }: ModeSwitchProps<T>) {
  return (
    <div className={`mode-switch ${columnsFor(modes.length)}`} role="radiogroup" aria-label={label} onKeyDown={moveRadio}>
      {modes.map(({ id, title, desc, disabled: unavailable }) => (
        <button key={id} type="button" role="radio" aria-checked={value === id} tabIndex={value === id ? 0 : -1} disabled={disabled || unavailable}
          className={`mode-card ${value === id ? 'mode-card--active' : ''}`} onClick={() => onChange(id)}>
          <strong>{title}</strong>
          <span>{desc}</span>
        </button>
      ))}
    </div>
  );
}
