import { useEffect, useRef, useState } from 'react';
import { CutoutEngine } from '../lib/cutout-engine';
import { errorMessage } from '../lib/error-message';
import type { Method } from '../lib/sticker';

export type Wanted = Method | 'auto';

export interface QueueEntry<Art> {
  id: number;
  file: File;
  wanted: Wanted;
  /** 還沒處理好時是 null。 */
  art: Art | null;
  /** 沒辦法照選的方式去背，改成保留背景。 */
  problem: string;
}

export const METHODS: ReadonlyArray<{ id: Wanted; label: string }> = [
  { id: 'auto', label: '自動去背' },
  { id: 'photo', label: '照片，找出主體' },
  { id: 'plain', label: '手繪圖，去掉底色' },
  { id: 'keep', label: '不去背' },
];

/** 把還沒處理的貼圖一張一張去背。改了設定要重做時，把 `art` 設回 null；`settingsOf` 是影響結果的設定，處理到一半改了就重來。 */
export function useStickerQueue<Art, Entry extends QueueEntry<Art>>(
  prepare: (entry: Entry, wanted: Wanted, engine: CutoutEngine, signal: AbortSignal) => Promise<Art>, settingsOf: (entry: Entry) => string,
) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  /** 正在處理的那一張。 */
  const [working, setWorking] = useState<Entry | null>(null);
  const engine = useRef<CutoutEngine | null>(null);
  const job = useRef<AbortController | null>(null);
  const nextId = useRef(0);

  useEffect(() => () => {
    job.current?.abort();
    engine.current?.stop();
  }, []);

  const isSame = (entry: Entry, other: Entry) => entry.id === other.id && settingsOf(entry) === settingsOf(other);
  // 處理到一半被拿掉或改了設定，就不必做完。
  const outdated = working !== null && !entries.some((entry) => isSame(entry, working));
  useEffect(() => {
    if (outdated) job.current?.abort();
  }, [outdated]);

  const waiting = entries.find(({ art }) => !art);
  useEffect(() => {
    if (working) return;
    if (!waiting) {
      // 全部做好就放掉模型占的記憶體。
      engine.current?.stop();
      engine.current = null;
      return;
    }
    const cutter = engine.current ??= new CutoutEngine();
    const { signal } = job.current = new AbortController();
    setWorking(waiting);
    void (async () => {
      let update: Partial<QueueEntry<Art>> | null = null;
      try {
        try {
          update = { art: await prepare(waiting, waiting.wanted, cutter, signal), problem: '' };
        } catch (failure) {
          signal.throwIfAborted();
          update = { art: await prepare(waiting, 'keep', cutter, signal), problem: `${errorMessage(failure, '無法去背')}，先保留背景` };
        }
      } catch (failure) {
        if (!signal.aborted) setErrors((previous) => [...previous, `${waiting.file.name}：${errorMessage(failure, '無法讀取檔案')}`]);
      }
      // 只有設定沒改過才採用，否則等下再做一次。
      setEntries((previous) => previous.flatMap((entry) => (isSame(entry, waiting) ? (update ? { ...entry, ...update } : []) : entry)));
      setWorking(null);
    })();
  // 每次只看輪到哪一張；其他的在開始時讀取最新的值就好。
  }, [waiting, working]);

  function replace(next: Entry[], note = '') {
    setEntries(next);
    setMessage(note);
    setErrors([]);
  }

  return {
    entries, message, errors, setMessage, setErrors, replace,
    working: working !== null,
    ready: entries.filter(({ art }) => art).length,
    add: (files: readonly File[], fresh: Omit<Entry, keyof QueueEntry<Art>>) => replace([
      ...entries, ...files.map((file) => ({ ...fresh, id: ++nextId.current, file, wanted: 'auto', art: null, problem: '' }) as unknown as Entry),
    ]),
    edit: (id: number, patch: Partial<Entry>) => replace(entries.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry))),
  };
}
