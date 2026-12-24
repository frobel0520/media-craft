import type { Size } from '../lib/crop-box';
import { flipOver, isTurned, mirrored, resetTurn, rotateBy, type TurnedCrop } from '../lib/turn';

interface TurnFieldsProps {
  value: TurnedCrop;
  /** 原本畫面的大小。 */
  source: Size;
  disabled?: boolean;
  onChange: (value: TurnedCrop) => void;
}

/** 旋轉與翻轉的按鈕。 */
export function TurnFields({ value, source, disabled = false, onChange }: TurnFieldsProps) {
  const flipped = mirrored(value.turn);
  return (
    <div className="transform-toolbar">
      <button type="button" className="btn btn--secondary btn--compact" disabled={disabled} onClick={() => onChange(rotateBy(value, source, 3))}>↺ 左轉 90°</button>
      <button type="button" className="btn btn--secondary btn--compact" disabled={disabled} onClick={() => onChange(rotateBy(value, source, 1))}>↻ 右轉 90°</button>
      {([['x', '⇄ 水平翻轉'], ['y', '⇅ 垂直翻轉']] as const).map(([axis, label]) => (
        <button key={axis} type="button" className={`btn btn--secondary btn--compact ${flipped[axis] ? 'btn--active' : ''}`} aria-pressed={flipped[axis]}
          disabled={disabled} onClick={() => onChange(flipOver(value, source, axis))}>{label}</button>
      ))}
      {isTurned(value.turn) && (
        <button type="button" className="btn btn--ghost btn--compact" disabled={disabled} onClick={() => onChange(resetTurn(value, source))}>重設方向</button>
      )}
    </div>
  );
}
