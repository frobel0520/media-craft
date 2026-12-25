import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { uniqueNames } from '../lib/format';
import { keepAwake } from '../lib/keep-awake';
import { saveFile } from '../lib/save-file';
import { describeRemaining } from '../lib/video-batch';
import { zipBlobs } from '../lib/zip-blob';
import { sortByName } from './SortableCards';

export const BATCH_MAX_FILES = 50;

/** 一個檔案的結果。 */
export interface BatchOutput {
  blob: Blob;
  fileName: string;
  byteLength: number;
  mimeType: string;
  /** 用過的網址，換掉結果時要釋放。 */
  url?: string;
  /** 和一般結果不同的地方。 */
  note?: string;
  /** `note` 是警告。 */
  overTarget?: boolean;
  outputWidth?: number;
  outputHeight?: number;
}

export interface BatchEntry<Info> {
  id: number;
  file: File;
  info: Info;
  result: BatchOutput | null;
  /** 產生 `result` 時的設定。 */
  resultKey: string;
  error: string;
  /** 失敗時的設定；換了設定就值得再試。 */
  errorKey: string;
}

export interface BatchJob {
  onProgress: (percent: number) => void;
  /** 正在做的事和一般不同時的說明；空字串是一般。 */
  onStage: (stage: string) => void;
  registerAbort: (abort: () => void) => void;
}

interface Working {
  id: number;
  /** 第幾個，從 1 開始。 */
  number: number;
  total: number;
  percent: number;
  stage: string;
  overall: number;
  remaining: string;
}

interface MediaBatchOptions<Info> {
  /** 會影響結果的設定；改了就要重做。 */
  settingsKey: string;
  unit: '部' | '段' | '張';
  what: string;
  zipName: string;
  /** 讀不到檔案時丟出錯誤。 */
  inspect: (file: File) => Promise<Info>;
  unreadable: string;
  /** 不能用目前的設定處理的原因；可以處理時是空字串。 */
  problemOf: (file: File, info: Info) => string;
  /** 取消時回傳 null。 */
  process: (file: File, info: Info, job: BatchJob) => Promise<BatchOutput | null>;
}

const release = (result: BatchOutput | null) => {
  if (result?.url) URL.revokeObjectURL(result.url);
};
export const asFile = ({ blob, fileName, mimeType }: BatchOutput, name = fileName) => new File([blob], name, { type: mimeType });

/** 多個檔案套用同一組設定，依序處理；可以取消後繼續，或只重做失敗的。 */
export function useMediaBatch<Info extends { durationSec: number }>({
  settingsKey, unit, what, zipName, inspect, unreadable, problemOf, process,
}: MediaBatchOptions<Info>) {
  type Entry = BatchEntry<Info>;
  const [entries, setEntries] = useState<Entry[]>([]);
  const [reading, setReading] = useState<{ done: number; total: number } | null>(null);
  const [working, setWorking] = useState<Working | null>(null);
  const [zipping, setZipping] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const nextId = useRef(0);
  /** 取消或離開後，先前的工作就不能再更新畫面。 */
  const run = useRef(0);
  const abort = useRef<(() => void) | null>(null);
  const latest = useRef(entries);
  latest.current = entries;
  const processing = working !== null;
  const busy = reading !== null || processing || zipping;

  useEffect(() => () => {
    run.current++;
    abort.current?.();
    for (const { result } of latest.current) release(result);
  }, []);
  useEffect(() => {
    if (!processing) return;
    const letSleep = keepAwake();
    // 處理可能要很久，不小心關掉分頁時先問一聲。
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => {
      letSleep();
      window.removeEventListener('beforeunload', warn);
    };
  }, [processing]);

  const problems = new Map(entries.map(({ id, file, info }) => [id, problemOf(file, info)]));
  const isDone = ({ result, resultKey }: Entry) => result !== null && resultKey === settingsKey;
  const hasFailed = (entry: Entry) => entry.errorKey === settingsKey && entry.error !== '';
  const waiting = entries.filter((entry) => !problems.get(entry.id) && !isDone(entry));
  const failed = waiting.filter(hasFailed);
  const blocked = entries.filter(({ id }) => problems.get(id));
  const finished = entries.filter(({ result }) => result !== null);
  const outdated = finished.filter((entry) => !isDone(entry));
  /** 換了設定之後，只下載新的結果；都還沒重做時才是先前的那些。 */
  const ready = finished.length > outdated.length ? finished.filter(isDone) : finished;

  /** 改了設定，先前的訊息就不適用了。 */
  function clearMessages() {
    setMessage('');
    setError('');
  }

  const update = (id: number, patch: Partial<Entry>) => setEntries((current) => current.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));

  function remove(removed: readonly Entry[], note: string) {
    const ids = new Set(removed.map(({ id }) => id));
    for (const { result } of removed) release(result);
    setEntries(entries.filter(({ id }) => !ids.has(id)));
    setError('');
    setMessage(note);
  }

  function sort() {
    setEntries(sortByName(entries));
    setMessage('已依檔名排序');
  }

  async function addFiles(files: File[]) {
    setMessage('');
    if (entries.length + files.length > BATCH_MAX_FILES) {
      setError(`最多 ${BATCH_MAX_FILES} ${unit}${what}`);
      return;
    }
    const current = ++run.current;
    const problemsFound: string[] = [];
    setError('');
    for (const [index, file] of files.entries()) {
      setReading({ done: index, total: files.length });
      let info: Info | null = null;
      try {
        info = await inspect(file);
      } catch (failure) {
        problemsFound.push(`${file.name}：${errorMessage(failure, unreadable)}`);
      }
      if (run.current !== current) return;
      if (info) {
        const entry: Entry = { id: ++nextId.current, file, info, result: null, resultKey: '', error: '', errorKey: '' };
        setEntries((existing) => [...existing, entry]);
      }
    }
    setReading(null);
    setError(problemsFound.join('\n'));
  }

  async function start() {
    const current = ++run.current;
    const isCurrent = () => run.current === current;
    const totalSec = waiting.reduce((sum, { info }) => sum + info.durationSec, 0) || 1;
    const startedAt = performance.now();
    let doneSec = 0;
    let overall = 0;
    clearMessages();
    for (const [index, { id, file, info, result: previous }] of waiting.entries()) {
      let stage = '';
      let percent = 0;
      const show = () => {
        if (!isCurrent()) return;
        // 超過大小要重做時，這一個的進度會歸零，整體進度不往回走。
        overall = Math.max(overall, (doneSec + (info.durationSec * percent) / 100) / totalSec);
        setWorking({ id, number: index + 1, total: waiting.length, percent, stage, overall, remaining: describeRemaining(performance.now() - startedAt, overall) });
      };
      show();
      try {
        const result = await process(file, info, {
          onProgress: (next) => { percent = next; show(); },
          onStage: (next) => { stage = next; show(); },
          registerAbort: (stop) => { abort.current = stop; },
        });
        if (!isCurrent()) {
          release(result);
          return;
        }
        if (result) {
          release(previous);
          update(id, { result, resultKey: settingsKey, error: '', errorKey: '' });
        }
      } catch (failure) {
        // 一個失敗不影響其他的。
        if (!isCurrent()) return;
        update(id, { error: errorMessage(failure, `無法處理這${unit}${what}，請改選其他輸出格式`), errorKey: settingsKey });
      }
      doneSec += info.durationSec;
    }
    abort.current = null;
    setWorking(null);
  }

  function cancel() {
    run.current++;
    abort.current?.();
    abort.current = null;
    setReading(null);
    setWorking(null);
    setMessage('已取消');
  }

  const results = () => {
    const names = uniqueNames(ready.map(({ result }) => result!.fileName));
    return ready.map(({ result }, index) => asFile(result!, names[index]));
  };

  async function downloadAll() {
    if (ready.length === 1) return saveFile(asFile(ready[0]!.result!));
    setZipping(true);
    setError('');
    try {
      const zip = await zipBlobs(results().map((file) => ({ name: file.name, blob: file })));
      saveFile(new File([zip], zipName, { type: zip.type }));
    } catch {
      setError(`無法打包 ZIP，請逐${unit}下載`);
    } finally {
      setZipping(false);
    }
  }

  return {
    unit, what, entries, problems, reading, working, zipping, busy, message, error, waiting, failed, blocked, finished, outdated, ready,
    isDone, hasFailed, clearMessages, remove, sort, addFiles, start, cancel, results, downloadAll,
  };
}

export type MediaBatch<Info extends { durationSec: number }> = ReturnType<typeof useMediaBatch<Info>>;
