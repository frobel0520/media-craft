import { useEffect, useId, type RefObject } from 'react';
import { addCut, keptSpans, type Span } from '../lib/cuts';
import { formatTime } from '../lib/waveform';

interface CutFieldsProps {
  /** 目前選取的範圍。 */
  selected: Span;
  /** 整個檔案。 */
  whole: Span;
  cuts: readonly Span[];
  disabled: boolean;
  /** 播放時會不會跳過剪掉的部分。 */
  note?: string;
  /** 清單顯示在別的地方。 */
  listElsewhere?: boolean;
  /** 剪掉選取的範圍之後，選取範圍回到整個檔案。 */
  onCut: (cuts: Span[]) => void;
  onRestore: (cuts: Span[]) => void;
}

/** 少於這個差距就當作選了整個檔案。 */
const WHOLE_TOLERANCE_SEC = 0.05;

type CutListProps = Pick<CutFieldsProps, 'cuts' | 'disabled' | 'note' | 'onRestore'>;

/** 剪掉的部分，可以逐段或全部還原。 */
export function CutList({ cuts, disabled, note, onRestore }: CutListProps) {
  if (cuts.length === 0) return null;
  return (
    <>
      {cuts.length > 1 && (
        <div className="cut-list__tools">
          <span>剪掉 {cuts.length} 段</span>
          <button type="button" className="btn btn--ghost btn--compact" disabled={disabled} onClick={() => onRestore([])}>全部還原</button>
        </div>
      )}
      <ul className="cut-list" aria-label="剪掉的部分">
        {cuts.map((cut) => {
          const label = `${formatTime(cut.startSec)} – ${formatTime(cut.endSec)}`;
          return (
            <li key={cut.startSec}>
              <span>剪掉 {label}</span>
              <button type="button" className="btn btn--ghost btn--compact" disabled={disabled} aria-label={`還原 ${label}`}
                onClick={() => onRestore(cuts.filter((other) => other !== cut))}>還原</button>
            </li>
          );
        })}
      </ul>
      {note && <p className="field__hint">{note}</p>}
    </>
  );
}

/** 剪掉中間：把選取的範圍剪掉，可以剪好幾段，也可以還原。 */
export function CutFields({ selected, whole, cuts, disabled, note, listElsewhere, onCut, onRestore }: CutFieldsProps) {
  const hint = useId();
  const next = addCut(cuts, selected);
  const isWhole = selected.startSec <= whole.startSec + WHOLE_TOLERANCE_SEC && selected.endSec >= whole.endSec - WHOLE_TOLERANCE_SEC;
  const isGone = keptSpans(selected, cuts).length === 0;
  const leavesNothing = !isWhole && keptSpans(whole, next).length === 0;
  return (
    <div className="cut-fields">
      <button type="button" className="btn btn--secondary" aria-describedby={hint}
        disabled={disabled || isWhole || isGone || leavesNothing || selected.endSec <= selected.startSec} onClick={() => onCut(next)}>
        ✂ 剪掉這段
      </button>
      <p id={hint} className="field__hint">
        {isGone ? '選取的這段已經剪掉了。'
          : leavesNothing ? '剪掉這段就什麼都不剩了，至少要留下一段。'
          : isWhole ? '要剪掉中間時，先選取不要的部分，再按「剪掉這段」。'
          : '輸出時只留下選取的部分；按「剪掉這段」則是反過來，留下其他部分。'}
      </p>
      {!listElsewhere && <CutList cuts={cuts} disabled={disabled} note={note} onRestore={onRestore} />}
    </div>
  );
}

/** 播放時跳過剪掉的部分；暫停時仍然可以停在裡面看。 */
export function useSkipCuts(player: RefObject<HTMLVideoElement | null>, cuts: readonly Span[]) {
  useEffect(() => {
    const video = player.current;
    if (!video || cuts.length === 0) return;
    let request = 0;
    // 播放器回報時間的間隔太長，自己逐格檢查才不會播出剪掉的部分。
    const check = () => {
      const cut = cuts.find(({ startSec, endSec }) => video.currentTime >= startSec && video.currentTime < endSec - 0.01);
      if (cut && !video.seeking) video.currentTime = cut.endSec;
      request = requestAnimationFrame(check);
    };
    const stop = () => cancelAnimationFrame(request);
    const start = () => {
      stop();
      check();
    };
    video.addEventListener('play', start);
    video.addEventListener('pause', stop);
    if (!video.paused) start();
    return () => {
      stop();
      video.removeEventListener('play', start);
      video.removeEventListener('pause', stop);
    };
  }, [player, cuts]);
}
