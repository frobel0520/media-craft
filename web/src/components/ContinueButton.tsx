import { createContext, useContext, useRef } from 'react';
import type { Deliver } from '../lib/save-file';
import { ToolActive } from './ToolPane';

/** 帶著檔案回到首頁，從能做的事裡選下一個功能。 */
export const ContinueWith = createContext<Deliver>(() => {});

interface ContinueButtonProps {
  label?: string;
  disabled?: boolean;
  /** 用 `deliver` 交出結果；按了才開始產生的，做好再呼叫也可以。 */
  onUse: (deliver: Deliver) => void;
}

/** 把結果直接交給其他工具，不必下載再重新選檔。放在下載按鈕前面。 */
export function ContinueButton({ label = '接著處理', disabled, onUse }: ContinueButtonProps) {
  const continueWith = useContext(ContinueWith);
  // 產生要花時間的，等待時已經切去別的工具就不再跳走。
  const here = useRef(false);
  here.current = useContext(ToolActive);
  return (
    <button type="button" className="btn btn--secondary" title="不用下載，直接交給其他工具" disabled={disabled}
      onClick={() => onUse((...files) => { if (here.current) continueWith(...files); })}>{label}</button>
  );
}
