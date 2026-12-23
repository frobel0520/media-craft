import type { ReactNode } from 'react';

interface ActionBarProps {
  /** 目前狀況，例如檔案大小、進度或「還缺什麼」。 */
  status?: ReactNode;
  /** 0–100；沒有在處理時傳 null。 */
  progress?: number | null;
  error?: string | null;
  /** 主要按鈕：開始、取消、下載。 */
  children: ReactNode;
}

/** 工具最下面的操作列。內容比畫面長時固定在畫面底部，不必捲到最後才按得到。 */
export function ActionBar({ status, progress = null, error, children }: ActionBarProps) {
  return (
    <section className="action-bar" aria-label="操作">
      {progress !== null && (
        <div className="progress-track" role="progressbar" aria-label="處理進度" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
          <div className="progress-track__fill" style={{ width: `${progress}%` }} />
        </div>
      )}
      {error && <p className="alert alert--error" role="alert">{error}</p>}
      <div className="action-bar__status" role="status">{status}</div>
      <div className="action-bar__buttons">{children}</div>
    </section>
  );
}
