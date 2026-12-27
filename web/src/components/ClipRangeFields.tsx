import type { RefObject } from 'react';
import type { Span } from '../lib/cuts';
import type { Playhead } from '../lib/playhead';
import { formatTimestamp } from '../lib/video-compress';
import { MIN_CLIP_SEC, setTrimEdge, type ClipTrim } from '../lib/video-merge-plan';
import { NumberField } from './NumberField';

/** 影片與 GIF 的時間怎麼說、最短能選多長。 */
export interface Timeline {
  what: '影片' | '動圖';
  whole: string;
  shortestSec: number;
  /** 新加的一句字幕先給這麼久；說完再調整。 */
  cueSec: number;
  /** 選的時間都不在保留的範圍裡時，接在「這段時間」後面的說明。 */
  cutAway: string;
  format: (sec: number) => string;
}

export const VIDEO_TIMELINE: Timeline = {
  what: '影片', whole: '整部影片', shortestSec: MIN_CLIP_SEC, cueSec: 3, format: formatTimestamp,
  cutAway: '不在「時間裁切」保留的片段裡，輸出的影片不會出現。',
};
/** 動圖知道每一格的時間，只選一格也可以。 */
export const GIF_TIMELINE: Timeline = {
  what: '動圖', whole: '整張動圖', shortestSec: 0.01, cueSec: 1, format: (sec) => `${sec.toFixed(2)} 秒`,
  cutAway: '已經在「剪頭尾」剪掉，不會出現。',
};

interface RangeEdgesProps {
  id: string;
  /** 欄位與按鈕的文字，例如「出現秒數」「從目前畫面出現」。 */
  words: { start: string; end: string; fromHere: string; toHere: string };
  shortestSec: number;
  /** 結束時包含目前這一格；知道影格長度的播放器才做得到。 */
  through?: boolean;
  range: ClipTrim;
  player: RefObject<Playhead | null>;
  durationSec: number;
  disabled: boolean;
  onChange: (range: ClipTrim) => void;
}

/** 開始與結束的秒數；可以輸入，也可以用目前的畫面。 */
export function RangeEdges({ id, words, shortestSec, through = false, range, player, durationSec, disabled, onChange }: RangeEdgesProps) {
  const total = Math.floor(durationSec * 100) / 100;
  const span = Math.min(shortestSec, total);

  function select(next: ClipTrim) {
    onChange(next);
    showRange(player.current, next, range);
  }
  function setToCurrent(edge: 'start' | 'end') {
    if (!player.current) return;
    const { currentTime, frameEnd } = player.current;
    onChange(setTrimEdge(range, edge, edge === 'end' && through ? frameEnd ?? currentTime : currentTime, total, shortestSec));
  }

  return (
    <div className="trim-fields">
      <NumberField id={`${id}-start`} label={words.start} decimals={2} value={range.startSec} min={0} max={Number((range.endSec - span).toFixed(2))}
        onChange={(startSec) => select({ ...range, startSec })} />
      <NumberField id={`${id}-end`} label={words.end} decimals={2} value={range.endSec} min={Number((range.startSec + span).toFixed(2))} max={total}
        onChange={(endSec) => select({ ...range, endSec })} />
      <button type="button" className="btn btn--secondary" disabled={disabled} onClick={() => setToCurrent('start')}>{words.fromHere}</button>
      <button type="button" className="btn btn--secondary" disabled={disabled} onClick={() => setToCurrent('end')}>{words.toHere}</button>
    </div>
  );
}

/** 停在剛改的那一端。結束的那一刻已經沒有了，所以停在前一點點。 */
function showRange(player: Playhead | null, next: ClipTrim, before: ClipTrim | null) {
  if (player) player.currentTime = next.startSec !== before?.startSec ? next.startSec : Math.max(next.startSec, next.endSec - 0.05);
}

interface ClipRangeFieldsProps extends Omit<RangeEdgesProps, 'words' | 'shortestSec' | 'range' | 'onChange'> {
  words: RangeEdgesProps['words'] & { label: string };
  timeline: Timeline;
  /** 全長時是 null。 */
  range: ClipTrim | null;
  /** 影片保留的各段。 */
  kept: readonly Span[] | null;
  /** 從全長換成「只在一段時間」時先給的範圍。 */
  initial: (totalSec: number) => ClipTrim;
  onChange: (range: ClipTrim | null) => void;
}

/** 整部影片，或只在一段時間；時間可以輸入，也可以用目前的畫面。 */
export function ClipRangeFields({
  id, words, timeline: { whole, shortestSec, cutAway }, through = false, range, player, durationSec, kept, disabled, initial, onChange,
}: ClipRangeFieldsProps) {
  return (
    <>
      <div className="video-mark-time">
        <label className="field">
          <span className="field__label">{words.label}</span>
          <select className="field__input" value={range ? 'part' : 'whole'} disabled={disabled} onChange={(event) => {
            if (event.currentTarget.value === 'whole') onChange(null);
            else {
              const first = initial(Math.floor(durationSec * 100) / 100);
              onChange(first);
              showRange(player.current, first, null);
            }
          }}>
            <option value="whole">{whole}</option>
            <option value="part">只在一段時間</option>
          </select>
        </label>
        {range && (
          <RangeEdges id={id} words={words} shortestSec={shortestSec} through={through} range={range} player={player} durationSec={durationSec} disabled={disabled} onChange={onChange} />
        )}
      </div>
      {range && kept && !kept.some(({ startSec, endSec }) => range.startSec < endSec && range.endSec > startSec) && (
        <p className="alert alert--note" role="status">這段時間{cutAway}</p>
      )}
    </>
  );
}
