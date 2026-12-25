import type { ReactNode } from 'react';
import { formatBytes, formatSavings } from '../lib/format';
import { saveFile } from '../lib/save-file';
import { formatDuration } from '../lib/video-compress';
import { ZIP_MAX_BYTES } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { ListTools } from './SortableCards';
import { asFile, type BatchEntry, type MediaBatch } from './useMediaBatch';

/** 換行時只在「·」後面斷開，數字和單位留在同一行。 */
const KEEP_TOGETHER = /(?<!·) /g;

interface MediaBatchQueueProps<Info extends { durationSec: number }> {
  batch: MediaBatch<Info>;
  /** 還在準備、不能開始。 */
  notReady: boolean;
  /** 結果和原檔的大小可以互相比較，例如壓縮；換成別種內容時不比較。 */
  comparesSize: boolean;
  /** 檔名旁邊的規格，例如影片尺寸。 */
  describe?: (info: Info) => string;
  thumbnail: (entry: BatchEntry<Info>) => ReactNode;
}

/** 批次處理的清單與操作列。 */
export function MediaBatchQueue<Info extends { durationSec: number }>({ batch, notReady, comparesSize, describe, thumbnail }: MediaBatchQueueProps<Info>) {
  const { unit, what, entries, problems, reading, working, zipping, busy, message, waiting, failed, blocked, finished, outdated, ready } = batch;
  /** 沒有長度的檔案（例如動圖）不加總。 */
  const total = entries.reduce((sum, { info }) => sum + info.durationSec, 0);
  const bytesBefore = ready.reduce((sum, { file }) => sum + file.size, 0);
  const bytesAfter = ready.reduce((sum, { result }) => sum + result!.byteLength, 0);
  const tooLargeToZip = ready.length > 1 && bytesAfter > ZIP_MAX_BYTES * 0.999;
  const counts = [
    finished.length > outdated.length && `已完成 ${finished.length - outdated.length} ${unit}`,
    failed.length > 0 && `${failed.length} ${unit}失敗`,
    waiting.length > failed.length && `${waiting.length - failed.length} ${unit}待處理`,
    blocked.length > 0 && `${blocked.length} ${unit}無法處理`,
  ].filter(Boolean).join('，');
  const status = reading ? `正在讀取 ${reading.done + 1}／${reading.total} ${unit}…`
    : working ? `處理中 ${Math.round(working.overall * 100)}%，第 ${working.number}／${working.total} ${unit}${working.stage && `，${working.stage}`}${working.remaining}`
    : (
      <>
        <strong>{[message, counts].filter(Boolean).join('。')}</strong>
        {ready.length > 0 && <span className="muted">{formatBytes(bytesBefore)} → {formatBytes(bytesAfter)}{comparesSize && `（${formatSavings(bytesBefore, bytesAfter).label}）`}</span>}
      </>
    );

  if (entries.length === 0 && !reading) return batch.error && <p role="alert" className="alert alert--error merge-errors">{batch.error}</p>;
  return (
    <>
      {entries.length > 0 && (
        <section className="panel queue" aria-label={`${what}清單`}>
          <ListTools count={`${entries.length} ${unit}${what}${total > 0 ? `，共 ${formatDuration(total)}` : ''}`} disabled={busy}
            onSort={entries.length > 1 ? batch.sort : undefined} onClear={() => batch.remove(entries, '')} />
          <ul className="task-list">
            {entries.map((entry) => {
              const { id, file, info, result } = entry;
              const problem = problems.get(id)!;
              const active = working?.id === id ? working : null;
              const old = result !== null && !batch.isDone(entry);
              return (
                <li key={id} className="task-card">
                  <div className="task-card__thumb batch-thumb">{thumbnail(entry)}</div>
                  <div className="task-card__body">
                    <div className="task-card__top">
                      <strong className="task-card__name" title={file.name}>{file.name}</strong>
                      <span className="task-card__dims">{[describe?.(info), info.durationSec > 0 && formatDuration(info.durationSec), formatBytes(file.size)].filter(Boolean).join(' · ').replace(KEEP_TOGETHER, '\u00a0')}</span>
                    </div>
                    <div className="badges">
                      {active && <span className="badge badge--info">處理中 {active.percent}%</span>}
                      {result && !active && (
                        <span className={`badge ${old ? 'badge--info' : 'badge--ok'}`}>
                          {result.outputWidth ? `${result.outputWidth} × ${result.outputHeight} · ` : ''}{formatBytes(result.byteLength)}
                          {comparesSize ? `（${formatSavings(file.size, result.byteLength).label}）` : ''}
                        </span>
                      )}
                      {result?.note && !active && <span className={`badge ${result.overTarget ? 'badge--warn' : 'badge--info'}`}>{result.note}</span>}
                      {old && !active && <span className="badge badge--warn">設定已改，下載的是先前的結果</span>}
                    </div>
                    {problem ? <p className="task-card__error">{problem}</p> : !active && batch.hasFailed(entry) && <p className="task-card__error">{entry.error}</p>}
                  </div>
                  <div className="task-card__actions">
                    {result && (
                      <button type="button" className="btn btn--secondary" aria-label={`下載 ${result.fileName}`} onClick={() => saveFile(asFile(result))}>下載</button>
                    )}
                    <button type="button" className="btn btn--ghost" disabled={busy} aria-label={`移除 ${file.name}`}
                      onClick={() => batch.remove([entry], `已移除 ${file.name}`)}>移除</button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <ActionBar error={batch.error || (tooLargeToZip && !busy ? `全部加起來超過 4 GB，放不進一個 ZIP，請逐${unit}下載` : '')}
        progress={working && Math.round(working.overall * 100)} status={status}>
        {waiting.length > 0 && !working && (
          <button type="button" className="btn btn--primary" disabled={busy || notReady} onClick={() => void batch.start()}>
            {failed.length === waiting.length ? '重試' : finished.length > outdated.length ? '繼續處理' : '開始處理'}（{waiting.length} {unit}）
          </button>
        )}
        {(working || reading) && <button type="button" className="btn btn--secondary" onClick={batch.cancel}>取消</button>}
        {!busy && finished.length > 0 && <ContinueButton onUse={(deliver) => deliver(...batch.results())} />}
        {!working && finished.length > 0 && (
          <button type="button" className={`btn ${waiting.length > 0 ? 'btn--secondary' : 'btn--primary'}`} disabled={busy || tooLargeToZip} onClick={() => void batch.downloadAll()}>
            {zipping ? '打包中…' : ready.length === 1 ? '下載' : `下載 ${ready.length} ${unit}（ZIP）`}
          </button>
        )}
      </ActionBar>
    </>
  );
}
