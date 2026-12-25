import type { ReactNode } from 'react';

export interface FoldProps {
  title: string;
  /** 目前的設定值；收起來也看得到，使用者才知道有東西會影響結果。 */
  value: string;
  /** 改過了，不是一開始的值；收在「其他調整」裡時要讓使用者知道。 */
  changed?: boolean;
  /** 一開始是否展開。之後由使用者自己開關，這個值改變時才會重設。 */
  open?: boolean;
  onToggle?: (open: boolean) => void;
  children: ReactNode;
}

/** 可以收合的一組設定。 */
export function Fold({ title, value, open = false, onToggle, children }: FoldProps) {
  return (
    <details className="fold" open={open} onToggle={(event) => onToggle?.(event.currentTarget.open)}>
      <summary className="fold__head">
        <strong>{title}</strong>
        <span className="muted">{value}</span>
      </summary>
      <div className="fold__body">{children}</div>
    </details>
  );
}
