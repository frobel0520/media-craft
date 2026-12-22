interface ColorFieldProps {
  id: string;
  label: string;
  value: string;
  hint?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}

/** 色塊旁邊寫出色碼，選到白色時才不會像一個空白欄位。 */
export function ColorField({ id, label, value, hint, disabled, onChange }: ColorFieldProps) {
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>{label}</label>
      <div className="field__input color-field">
        <input id={id} type="color" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
        <span aria-hidden="true">{value.toUpperCase()}</span>
      </div>
      {hint && <p className="field__hint">{hint}</p>}
    </div>
  );
}
