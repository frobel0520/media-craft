import type { ReactNode } from 'react';

interface FoldProps {
  title: string;
  /** 目前的設定值；收起來也看得到，使用者才知道有東西會影響結果。 */
  value: string;
  /** 一開始是否展開。之後由使用者自己開關，這個值改變時才會重設。 */
  open?: boolean;
  children: ReactNode;
}

/** 可以收合的一組設定。 */
export function Fold({ title, value, open = false, children }: FoldProps) {
  return (
    <details className="fold" open={open}>
      <summary className="fold__head">
        <strong>{title}</strong>
        <span className="muted">{value}</span>
      </summary>
      <div className="fold__body">{children}</div>
    </details>
  );
}
