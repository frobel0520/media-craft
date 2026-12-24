import { useEffect, useRef, useState } from 'react';
import type { Span } from '../lib/cuts';
import { errorMessage } from '../lib/error-message';
import { applySilences, findSilences, SILENCE_LENGTHS, SILENCE_SENSITIVITIES, type Levels } from '../lib/silence';

interface SilenceFieldsProps {
  /** 換了檔案就要重新量音量。 */
  source: object;
  measure: (onProgress: (percent: number) => void, signal: AbortSignal) => Promise<Levels>;
  selected: Span;
  cuts: readonly Span[];
  disabled: boolean;
  onCut: (cuts: Span[]) => void;
}

/** 找出安靜的地方一次剪掉；結果放進剪掉的清單，可以逐段還原。 */
export function SilenceFields({ source, measure, selected, cuts, disabled, onCut }: SilenceFieldsProps) {
  const [minSec, setMinSec] = useState<number>(1);
  const [sensitivity, setSensitivity] = useState<number>(0.4);
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const levels = useRef<Levels | null>(null);
  /** 上一次自動剪掉的部分。 */
  const found = useRef<readonly Span[]>([]);
  const job = useRef<AbortController | null>(null);
  // 量音量要一段時間，期間可能又剪了別的地方。
  const latest = useRef({ selected, cuts });
  latest.current = { selected, cuts };

  useEffect(() => {
    setMessage('');
    setProgress(null);
    return () => {
      job.current?.abort();
      levels.current = null;
      found.current = [];
    };
  }, [source]);

  async function find() {
    const current = new AbortController();
    job.current?.abort();
    job.current = current;
    setMessage('');
    setFailed(false);
    setProgress(0);
    try {
      levels.current ??= await measure((percent) => { if (!current.signal.aborted) setProgress(percent); }, current.signal);
      if (current.signal.aborted) return;
      const silences = findSilences(levels.current, { minSec, sensitivity });
      const next = applySilences(latest.current.cuts, silences, latest.current.selected, found.current);
      found.current = next.added;
      const seconds = next.added.reduce((sum, { startSec, endSec }) => sum + endSec - startSec, 0);
      setMessage(next.added.length > 0
        ? `找到 ${next.added.length} 處，共剪掉 ${seconds.toFixed(1)} 秒。播放聽聽看，不要剪的可以還原。`
        : '沒有找到安靜的地方。可以把停頓的長度改短，或改選「有一點聲音也剪」。');
      onCut(next.cuts);
    } catch (failure) {
      if (current.signal.aborted) return;
      setFailed(true);
      setMessage(errorMessage(failure, '讀不到聲音，請重試'));
    } finally {
      if (job.current === current) {
        job.current = null;
        setProgress(null);
      }
    }
  }

  const busy = progress !== null;
  return (
    <fieldset className="silence-fields" disabled={disabled || busy}>
      <legend className="field__label">自動剪掉安靜的地方</legend>
      <label className="field">
        <span className="field__label">停頓超過</span>
        <select className="field__input" value={minSec} onChange={(event) => setMinSec(Number(event.currentTarget.value))}>
          {SILENCE_LENGTHS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="field">
        <span className="field__label">多安靜才剪</span>
        <select className="field__input" value={sensitivity} onChange={(event) => setSensitivity(Number(event.currentTarget.value))}>
          {SILENCE_SENSITIVITIES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <button type="button" className="btn btn--secondary" onClick={() => void find()}>
        {busy ? `正在聽… ${progress}%` : '找出並剪掉'}
      </button>
      {message && <p className={failed ? 'task-card__error' : 'field__hint'} role="status">{message}</p>}
    </fieldset>
  );
}
