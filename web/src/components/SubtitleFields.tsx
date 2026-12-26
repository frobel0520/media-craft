import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Box, Size } from '../lib/crop-box';
import type { Span } from '../lib/cuts';
import { canDrag, matchesAccept, sortFiles } from '../lib/file-accept';
import {
  CUE_MAX_TEXT, cleanCueText, drawSubtitle, parseSubtitles, sortCues, SUBTITLE_MAX_BYTES, textAt, writeSrt,
  type Cue, type Subtitles, type SubtitleStyle,
} from '../lib/subtitles';
import { middleOf, type Playhead } from '../lib/playhead';
import { decodeSubtitles } from '../lib/subtitle-encoding';
import { SUBTITLE_ACCEPT, SUBTITLE_NAMES } from '../lib/subtitle-file';
import { boxStyle } from './AdjustableBox';
import { VIDEO_TIMELINE } from './ClipRangeFields';
import { NumberField } from './NumberField';
import { useEdits } from './useEdits';

type Row = Cue & { id: number };

const STYLE: SubtitleStyle = { look: 'white', scale: 6, place: 'bottom', inset: 6 };
const LOOKS: ReadonlyArray<{ id: SubtitleStyle['look']; label: string }> = [
  { id: 'white', label: '白字黑邊' }, { id: 'yellow', label: '黃字黑邊' }, { id: 'box', label: '黑底白字' },
];
const NO_TIME = '找不到時間。每一句前面要有「00:00:01,000 --> 00:00:03,000」這樣的時間；只有文字的話，請按「在目前畫面加一句」。';
const PREVIEW_MAX_SIDE = 1920;
const round = (sec: number) => Number(sec.toFixed(2));

/** 影片或 GIF 的字幕。換檔案時留著，同一份字幕可以用在另一個版本。 */
export function useSubtitles(timeline = VIDEO_TIMELINE, defaults: Partial<SubtitleStyle> = {}) {
  const edits = useEdits<Row>();
  const [style, setStyle] = useState<SubtitleStyle>({ ...STYLE, ...defaults });
  const { items } = edits;
  const subtitles = useMemo<Subtitles | null>(() => {
    const cues = items.map(({ startSec, endSec, text }) => ({ startSec, endSec, text: cleanCueText(text) })).filter(({ text }) => text);
    return cues.length ? { cues, style } : null;
  }, [items, style]);
  return {
    timeline, edits, style, subtitles,
    current: edits.current ?? items[0],
    changeStyle: (patch: Partial<SubtitleStyle>) => setStyle((previous) => ({ ...previous, ...patch })),
    summary: subtitles ? `${subtitles.cues.length} 句` : '沒有加',
  };
}

interface SubtitleFieldsProps {
  videoSubtitles: ReturnType<typeof useSubtitles>;
  player: RefObject<Playhead | null>;
  durationSec: number;
  /** 保留的各段。 */
  kept: readonly Span[] | null;
  baseName: string;
  disabled: boolean;
}

export function SubtitleFields({ videoSubtitles, player, durationSec, kept, baseName, disabled }: SubtitleFieldsProps) {
  const { timeline: { what, shortestSec, cueSec, cutAway, format }, edits, style, changeStyle, subtitles, current } = videoSubtitles;
  const { items } = edits;
  const input = useRef<HTMLInputElement>(null);
  const textField = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState('');
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const [shiftSec, setShiftSec] = useState(0.5);
  const total = Math.floor(durationSec * 100) / 100;
  const span = Math.min(shortestSec, total);

  // 只捲動清單，頁面不動。
  const currentId = current?.id;
  useEffect(() => {
    const item = list.current?.querySelector<HTMLElement>('[aria-current]');
    if (!item || !list.current) return;
    const { scrollTop, clientHeight } = list.current;
    if (item.offsetTop < scrollTop || item.offsetTop + item.offsetHeight > scrollTop + clientHeight) list.current.scrollTop = item.offsetTop - clientHeight / 3;
  }, [currentId]);

  const now = () => player.current?.currentTime ?? 0;
  const seek = (sec: number) => {
    if (player.current) player.current.currentTime = Math.min(total, Math.max(0, sec));
  };

  function load(source: string): boolean {
    const { cues, skipped } = parseSubtitles(source);
    if (!cues.length) {
      setMessage({ text: skipped ? '讀到的句子都沒有文字，或時間不對，沒有加入。' : NO_TIME, failed: true });
      return false;
    }
    const rows = cues.map((cue) => ({ ...cue, id: edits.newId() }));
    edits.commit(rows);
    edits.select(rows[0]!.id);
    seek(rows[0]!.startSec);
    setMessage({ text: `已加入 ${cues.length} 句${skipped ? `，另外 ${skipped} 句沒有文字或時間不對，沒有加入` : ''}。`, failed: false });
    return true;
  }

  async function choose(files: File[]) {
    const { accepted: [file], notice } = sortFiles(files, {
      accepts: (candidate) => matchesAccept(candidate, SUBTITLE_ACCEPT), formats: SUBTITLE_NAMES, multiple: false, maxBytes: SUBTITLE_MAX_BYTES,
    });
    if (!file) return setMessage({ text: notice, failed: true });
    try {
      load(decodeSubtitles(new Uint8Array(await file.arrayBuffer())).text);
    } catch {
      setMessage({ text: `${file.name}：無法讀取，檔案可能損壞`, failed: true });
    }
  }

  function add() {
    player.current?.pause();
    setMessage(null);
    // 沒寫字的句子不會輸出，留著只會讓清單變亂。
    const written = items.filter(({ text }) => text.trim());
    const last = Math.max(0, total - span);
    let start = Math.min(now(), last);
    // 同一個時間已經有一句：接在它後面。
    for (let near; start < last && (near = written.find(({ startSec }) => Math.abs(startSec - start) < span));) {
      start = Math.min(last, Math.max(near.endSec, start + span));
      // 那一句已經到最後：各分一半，新的一句才看得到。
      if (start === last) start = Math.min(last, Math.max(near.startSec + span, (near.startSec + total) / 2));
    }
    start = round(start);
    const next = written.find(({ startSec }) => startSec > start);
    const row = { id: edits.newId(), startSec: start, endSec: round(Math.max(start + span, Math.min(start + cueSec, next?.startSec ?? total, total))), text: '' };
    // 說到新的一句，上一句就該消失。
    const before = written.map((cue) => (cue.startSec < start && cue.endSec > start ? { ...cue, endSec: start } : cue));
    edits.commit(sortCues([...before, row]));
    edits.select(row.id);
    seek(start);
    requestAnimationFrame(() => textField.current?.focus());
  }

  function change(patch: Partial<Cue>, kind: string) {
    const next = { ...current!, ...patch };
    // 正在改的那一句要看得到。
    if (kind === 'start' || (kind === 'text' && !(now() >= next.startSec && now() < next.endSec))) seek(next.startSec);
    if (kind === 'end') seek(Math.max(next.startSec, next.endSec - 0.05));
    // 重新選取會中斷連續修改，每打一個字就要多按一次復原。
    if (edits.current?.id !== next.id) edits.select(next.id);
    edits.commit(sortCues(items.map((item) => (item.id === next.id ? next : item))), `${kind}${next.id}`);
  }

  function remove() {
    const index = items.findIndex(({ id }) => id === current!.id);
    edits.remove(current!.id);
    edits.select((items[index + 1] ?? items[index - 1])?.id ?? null);
  }

  const shift = (by: number) =>
    edits.commit(items.map((item) => ({ ...item, startSec: round(item.startSec + by), endSec: round(item.endSec + by) })), 'shift');

  function saveSrt() {
    const url = URL.createObjectURL(new Blob([writeSrt(subtitles!.cues)], { type: 'application/x-subrip' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${baseName}.srt`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  const late = subtitles?.cues.filter(({ startSec, endSec }) => startSec >= total || endSec <= 0).length ?? 0;
  const allCut = kept && subtitles && !subtitles.cues.some((cue) => kept.some(({ startSec, endSec }) => cue.startSec < endSec && cue.endSec > startSec));

  return (
    <div className="subtitle-fields">
      <input ref={input} type="file" hidden accept={canDrag() ? SUBTITLE_ACCEPT : undefined} aria-label="字幕檔" onChange={(event) => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        void choose(files);
      }} />
      <div className="transform-toolbar">
        <button type="button" className="btn btn--secondary" disabled={disabled} onClick={() => input.current?.click()}>{items.length ? '更換' : '選取'}字幕檔</button>
        <button type="button" className={`btn btn--secondary ${pasting ? 'btn--active' : ''}`} aria-expanded={pasting} disabled={disabled}
          onClick={() => setPasting(!pasting)}>貼上字幕</button>
        <button type="button" className="btn btn--secondary" disabled={disabled} onClick={add}>在目前畫面加一句</button>
      </div>
      {pasting && (
        <div className="subtitle-paste">
          <label className="field">
            <span className="field__label">字幕檔的內容</span>
            <textarea className="field__input" rows={5} value={pasted} disabled={disabled} spellCheck={false}
              placeholder={'1\n00:00:01,000 --> 00:00:03,000\n第一句字幕'} onChange={(event) => setPasted(event.currentTarget.value)} />
          </label>
          <button type="button" className="btn btn--secondary" disabled={disabled || !pasted.trim()} onClick={() => {
            if (!load(pasted)) return;
            setPasting(false);
            setPasted('');
          }}>{items.length ? '取代目前的字幕' : '加入字幕'}</button>
        </div>
      )}
      {message && <p role={message.failed ? 'alert' : 'status'} className={message.failed ? 'alert alert--error' : 'field__hint'}>{message.text}</p>}
      {!current && !message && <p className="field__hint">可以用 SRT、VTT、ASS 等字幕檔，或邊播放邊逐句輸入。字幕會直接畫在{what === 'GIF' ? ' GIF ' : what}上。</p>}

      {(current || edits.canUndo || edits.canRedo) && (
        <div className="transform-toolbar">
          <button type="button" className="btn btn--secondary btn--compact" disabled={disabled || !edits.canUndo} onClick={edits.undo}>復原</button>
          <button type="button" className="btn btn--secondary btn--compact" disabled={disabled || !edits.canRedo} onClick={edits.redo}>重做</button>
          <button type="button" className="btn btn--secondary btn--compact" disabled={!subtitles} onClick={saveSrt}>下載 SRT</button>
          <button type="button" className="btn btn--ghost btn--compact" disabled={disabled || !current} onClick={() => {
            edits.clear();
            setMessage(null);
          }}>清空</button>
        </div>
      )}

      {current && (
        <>
          <div className="subtitle-columns">
            <ol ref={list} className="cue-list" aria-label="字幕清單">
              {items.map((item) => (
                <li key={item.id}>
                  <button type="button" className="cue-list__item" aria-current={item.id === current.id || undefined} onClick={() => {
                    edits.select(item.id);
                    seek(item.startSec);
                  }}>
                    <span className="cue-list__time">{format(Math.max(0, item.startSec))}</span>
                    <span className="cue-list__text">{cleanCueText(item.text).replace(/\n/g, ' ') || '（還沒有文字）'}</span>
                  </button>
                </li>
              ))}
            </ol>
            <div className="subtitle-editor">
              <label className="field">
                <span className="field__label">第 {items.indexOf(current) + 1}／{items.length} 句的文字</span>
                <textarea ref={textField} className="field__input" rows={2} maxLength={CUE_MAX_TEXT} value={current.text} disabled={disabled} placeholder="輸入這一句的文字"
                  onChange={(event) => change({ text: event.currentTarget.value }, 'text')} />
              </label>
              <div className="subtitle-times">
                <NumberField key={`start${current.id}`} id="subtitle-start" label="出現秒數" decimals={2} value={current.startSec} min={0} max={round(Math.max(0, current.endSec - span))}
                  onChange={(startSec) => change({ startSec }, 'start')} />
                <NumberField key={`end${current.id}`} id="subtitle-end" label="消失秒數" decimals={2} value={current.endSec} min={round(current.startSec + span)} max={round(Math.max(total, current.endSec))}
                  onChange={(endSec) => change({ endSec }, 'end')} />
                <button type="button" className="btn btn--secondary" disabled={disabled} onClick={() => {
                  const startSec = round(Math.min(now(), total - span));
                  change({ startSec, endSec: Math.max(current.endSec, round(startSec + span)) }, 'start');
                }}>從目前畫面出現</button>
                <button type="button" className="btn btn--secondary" disabled={disabled} onClick={() => {
                  const endSec = round(Math.max(now(), span));
                  change({ endSec, startSec: Math.min(current.startSec, round(endSec - span)) }, 'end');
                }}>到目前畫面消失</button>
              </div>
              <button type="button" className="btn btn--ghost btn--compact" disabled={disabled} onClick={remove}>移除這一句</button>
            </div>
          </div>
          {late > 0 && <p className="alert alert--note" role="status">有 {late} 句不在{what === 'GIF' ? ' GIF ' : what}的時間內，不會出現。</p>}
          {allCut && late < subtitles.cues.length && <p className="alert alert--note" role="status">字幕的時間都{cutAway}</p>}

          <div className="field-grid">
            <label className="field">
              <span className="field__label">樣式</span>
              <select className="field__input" value={style.look} disabled={disabled} onChange={(event) => changeStyle({ look: event.currentTarget.value as SubtitleStyle['look'] })}>
                {LOOKS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field__label">位置</span>
              <select className="field__input" value={style.place} disabled={disabled} onChange={(event) => changeStyle({ place: event.currentTarget.value as SubtitleStyle['place'] })}>
                <option value="bottom">下方</option>
                <option value="top">上方</option>
              </select>
            </label>
            <label className="field">
              <span className="field__label">字幕大小：短邊的 {style.scale}%</span>
              <input type="range" min={3} max={14} step={0.5} value={style.scale} disabled={disabled} onChange={(event) => changeStyle({ scale: Number(event.currentTarget.value) })} />
            </label>
            <label className="field">
              <span className="field__label">離{style.place === 'top' ? '上' : '下'}緣：高度的 {style.inset}%</span>
              <input type="range" min={0} max={45} value={style.inset} disabled={disabled} onChange={(event) => changeStyle({ inset: Number(event.currentTarget.value) })} />
            </label>
          </div>
          <div className="subtitle-shift">
            <NumberField id="subtitle-shift" label="時間對不上時，全部移動（秒）" decimals={2} value={shiftSec} min={0.05} max={3600} onChange={setShiftSec} />
            <button type="button" className="btn btn--secondary" disabled={disabled} onClick={() => shift(-shiftSec)}>全部提早</button>
            <button type="button" className="btn btn--secondary" disabled={disabled} onClick={() => shift(shiftSec)}>全部延後</button>
          </div>
        </>
      )}
    </div>
  );
}

interface SubtitlePreviewProps {
  subtitles: Subtitles;
  /** 留下的範圍；字幕放在這裡面。 */
  area: Box;
  /** 轉好方向之後的整個畫面。 */
  frame: Size;
  player: RefObject<Playhead | null>;
}

/** 蓋在預覽上的字幕，位置和輸出的一樣。 */
export function SubtitlePreview({ subtitles, area, frame, player }: SubtitlePreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const shrink = Math.min(1, PREVIEW_MAX_SIDE / Math.max(area.width, area.height));
  const width = Math.round(area.width * shrink);
  const height = Math.round(area.height * shrink);

  useEffect(() => {
    const video = player.current;
    const context = canvas.current?.getContext('2d');
    if (!video || !context) return;
    Object.assign(context.canvas, { width, height });
    let drawn = '';
    let timer = 0;
    const draw = () => {
      const text = textAt(subtitles.cues, middleOf(video));
      if (text === drawn) return;
      context.clearRect(0, 0, width, height);
      if (text) drawSubtitle(context, width, height, text, subtitles.style);
      drawn = text;
    };
    // 播放器大約 0.25 秒才通知一次時間，字幕會慢半拍，所以播放時逐格檢查。
    const follow = () => {
      cancelAnimationFrame(timer);
      draw();
      if (!video.paused) timer = requestAnimationFrame(follow);
    };
    follow();
    const events = ['play', 'pause', 'timeupdate', 'seeking', 'seeked'];
    for (const name of events) video.addEventListener(name, follow);
    return () => {
      cancelAnimationFrame(timer);
      for (const name of events) video.removeEventListener(name, follow);
    };
  }, [subtitles, width, height, player]);

  return <canvas ref={canvas} className="video-mark" style={boxStyle(area, frame)} aria-hidden="true" />;
}
