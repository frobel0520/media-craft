import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { canDrag, matchesAccept } from '../lib/file-accept';
import { uniqueNames } from '../lib/format';
import { saveFile } from '../lib/save-file';
import { decodeSubtitles, encodingLabel, SUBTITLE_ENCODINGS, type DecodedSubtitles, type SubtitleEncoding } from '../lib/subtitle-encoding';
import {
  plainText, readSubtitles, retimer, showClock, SUBTITLE_ACCEPT, SUBTITLE_FORMATS, SUBTITLE_NAMES, SUBTITLED_VIDEO_ACCEPT, SUBTITLED_VIDEO_NAMES, writeSubtitles,
  type SubtitleFile, type SubtitleFormat, type SubtitleLine, type Timing,
} from '../lib/subtitle-file';
import { languageName, readVideoSubtitles, trackBytes, trackNames, type EmbeddedTrack } from '../lib/video-subtitles';
import { zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { ClockField } from './ClockField';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { FoldStack } from './FoldStack';
import { Hero } from './Hero';
import { SecondsField } from './SecondsField';
import { ListTools, sortByName } from './SortableCards';
import { CurrentEntry, useEntry } from './ToolPane';

const MAX_FILES = 100;
const MAX_BYTES = 10 * 1024 * 1024;
/** 太長的文字會讓畫面卡住，預覽只放前面這些字。 */
const PREVIEW_LETTERS = 200_000;
const MAX_SHIFT = 36_000;
const ACCEPT = `${SUBTITLE_ACCEPT},.txt`;
const isVideo = (file: File) => matchesAccept(file, SUBTITLED_VIDEO_ACCEPT) && !matchesAccept(file, ACCEPT);
const NO_TIME = '找不到時間，可能不是字幕檔，或是不支援的格式';

interface Entry {
  id: number; file: File; bytes: Uint8Array; decoded: DecodedSubtitles; content: SubtitleFile;
  /** 從影片取出來的：語言與名稱。 */
  about?: string;
}
/** 要對到指定時間的一句。 */
interface Pin { line: number; atSec: number }
interface Adjust { kind: 'shift' | 'stretch'; later: boolean; seconds: number; from: number; pins: [Pin, Pin] | null }
const UNCHANGED: Adjust = { kind: 'shift', later: true, seconds: 0, from: 0, pins: null };

const formatOf = (format: SubtitleFormat) => SUBTITLE_FORMATS.find(({ id }) => id === format)!;
const nameOf = (format: SubtitleFormat) => formatOf(format).name;
const aboutOf = ({ content, decoded, about }: Entry) => `${about ? `${about} · ` : ''}${content.lines.length.toLocaleString()} 句 · ${nameOf(content.format)} · ${encodingLabel(decoded.encoding)}`;
const aboutTrack = ({ language, title, forced, described }: EmbeddedTrack) => {
  const name = languageName(language);
  return [name, title !== name && title, forced && '只有外語對白', described && '含聲音說明'].filter(Boolean).join(' · ');
};
const labelOf = ({ startSec, text }: SubtitleLine) => {
  const words = plainText(text).replace(/\n/g, ' ');
  return `${showClock(startSec).slice(0, 8)}　${words.length > 24 ? `${words.slice(0, 24)}…` : words}`;
};
const pinsOf = (lines: readonly SubtitleLine[]): [Pin, Pin] => [
  { line: 0, atSec: lines[0]!.startSec }, { line: lines.length - 1, atSec: lines.at(-1)!.startSec }];

/** 字幕檔轉檔、調整時間、修正亂碼，或取出影片裡的字幕。 */
export default function SubtitleWorkbench() {
  const feature = useContext(CurrentEntry)?.feature;
  const [entries, setEntries] = useState<Entry[]>([]);
  const [shownId, setShownId] = useState<number | null>(null);
  const [format, setFormat] = useState<SubtitleFormat | 'same' | null>(null);
  const [encoding, setEncoding] = useState<SubtitleEncoding | null>(null);
  const [adjust, setAdjust] = useState<Adjust>(UNCHANGED);
  const [stamps, setStamps] = useState(false);
  const [marked, setMarked] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  /** 影片裡沒有取出來的字幕。 */
  const [left, setLeft] = useState('');
  const [reading, setReading] = useState<{ count: number; percent: number } | null>(null);
  const work = useRef<AbortController | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const nextId = useRef(0);
  useEntry(reading !== null, () => setNote(''));
  useEffect(() => () => work.current?.abort(), []);
  const fromVideo = feature?.preset === 'video';

  const shown = entries.find(({ id }) => id === shownId) ?? entries[0];
  const only = entries.length === 1 ? shown! : null;
  const lines = shown?.content.lines ?? [];
  // 還沒選格式時，來轉檔的人多半要 SRT；已經都是 SRT 就換 VTT。其他事情維持原本的格式。
  const chosen = format ?? (feature?.part !== 'output' || fromVideo ? 'same' : entries.every(({ content }) => content.format === 'srt') ? 'vtt' : 'srt');
  const targetOf = ({ content }: Entry): SubtitleFormat => (chosen === 'same' ? content.format : chosen);
  const target = shown && targetOf(shown);

  /** 好幾個檔案時只能一起移動，不能指定某一句。 */
  const kind = only ? adjust.kind : 'shift';
  const from = only ? adjust.from : 0;
  const pins = adjust.pins ?? (lines.length ? pinsOf(lines) : null);
  const timing: Timing = kind === 'stretch' && pins
    ? { kind, first: pins[0], last: pins[1] } : { kind: 'shift', bySec: adjust.later ? adjust.seconds : -adjust.seconds, from };
  const problem = kind !== 'stretch' || !pins ? ''
    : lines[pins[0].line]!.startSec === lines[pins[1].line]!.startSec ? '請選時間不同的兩句'
    : (lines[pins[0].line]!.startSec < lines[pins[1].line]!.startSec) !== (pins[0].atSec < pins[1].atSec) ? '兩句的先後順序要和原本一樣' : '';

  const write = (entry: Entry) => writeSubtitles(entry.content, targetOf(entry), { retime: retimer(entry.content.lines, timing), stamps });
  const timingKey = JSON.stringify(timing);
  const text = useMemo(() => (shown && !problem ? write(shown) : ''), [shown, target, timingKey, stamps, problem]);
  const lost = useMemo(() => {
    if (!shown || problem) return 0;
    const retime = retimer(shown.content.lines, timing);
    return shown.content.lines.filter((line) => (retime(line)?.endSec ?? 0) <= 0).length;
  }, [shown, timingKey, problem]);
  const choices = useMemo(() => lines.map((line, index) => <option key={index} value={index}>{labelOf(line)}</option>), [lines]);

  function open(id: number, file: File, bytes: Uint8Array, choice: SubtitleEncoding | null): Entry {
    const decoded = decodeSubtitles(bytes, choice ?? undefined);
    const content = readSubtitles(decoded.text);
    if (!content) throw new Error(NO_TIME);
    if (!content.lines.length) throw new Error('讀到的句子都沒有文字，或時間不對');
    return { id, file, bytes, decoded, content };
  }

  /** 影片裡的每一份字幕各當成一個字幕檔。 */
  async function openVideo(file: File, signal: AbortSignal, onProgress: (percent: number) => void, leave: (reason: string) => void): Promise<Entry[]> {
    const { tracks, pictures, unknown, broken } = await readVideoSubtitles(file, { signal, onProgress });
    const names = trackNames(file.name, tracks);
    const found = tracks.flatMap((track, index): Entry[] => {
      const bytes = trackBytes(track);
      try {
        return [{ ...open(++nextId.current, new File([bytes], `${names[index]}.${track.format}`), bytes, encoding), about: aboutTrack(track) }];
      } catch {
        return [];
      }
    });
    if (!found.length) {
      throw new Error(pictures ? '裡面的字幕是圖片（藍光或 DVD），不能轉成文字' : unknown ? '裡面的字幕是不支援的格式' : tracks.length ? '裡面的字幕沒有內容'
        : broken ? '檔案不完整，讀不到字幕' : '裡面沒有字幕。看得到字幕的話，是直接印在畫面上，取不出來');
    }
    if (pictures) leave(`另外 ${pictures} 份字幕是圖片，不能轉成文字`);
    if (unknown) leave(`另外 ${unknown} 份字幕是不支援的格式`);
    if (broken) leave('檔案不完整，後面的字幕可能沒有取出來');
    return found;
  }

  /** 檔案換了，指定的句子就不是原本那一句。 */
  function replace(next: Entry[]) {
    setEntries(next);
    setAdjust((current) => (next.length ? { ...current, from: 0, pins: null } : UNCHANGED));
    // 全部移除後換別的檔案，不該沿用上一批的編碼。
    if (!next.length) {
      setEncoding(null);
      setLeft('');
    }
    setNote('');
  }

  async function addFiles(files: File[]) {
    setError('');
    if (entries.length + files.length > MAX_FILES) return setError(`一次最多 ${MAX_FILES} 個檔案`);
    const added: Entry[] = [];
    const problems: string[] = [];
    const leftovers: string[] = [];
    const { signal } = work.current = new AbortController();
    for (const [index, { file }] of sortByName(files.map((each) => ({ file: each }))).entries()) {
      try {
        if (isVideo(file)) {
          const show = (percent: number) => setReading({ count: files.length, percent: Math.floor((index * 100 + percent) / files.length) });
          show(0);
          added.push(...await openVideo(file, signal, show, (reason) => leftovers.push(`${file.name}：${reason}。`)));
        } else {
          if (file.size > MAX_BYTES) throw new Error('超過 10 MB，不像是字幕檔');
          added.push(open(++nextId.current, file, new Uint8Array(await file.arrayBuffer()), encoding));
        }
      } catch (failure) {
        if (signal.aborted) return setReading(null);
        problems.push(`${file.name}：${errorMessage(failure, '無法讀取，檔案可能損壞')}`);
      }
    }
    setReading(null);
    if (entries.length + added.length > MAX_FILES) return setError(`字幕加起來超過 ${MAX_FILES} 份，請分批加入`);
    if (added.length) {
      replace([...entries, ...added]);
      setShownId(added[0]!.id);
      setLeft(leftovers.join('\n'));
    }
    setError(problems.join('\n'));
  }

  function reread(choice: SubtitleEncoding | null) {
    setError('');
    try {
      const next = entries.map(({ id, file, bytes, about }) => ({ ...open(id, file, bytes, choice), about }));
      setEncoding(choice);
      replace(next);
    } catch {
      setError(`用「${choice ? encodingLabel(choice) : '自動判斷'}」讀不出內容，請換一種`);
    }
  }

  function change(patch: Partial<Adjust>) {
    setAdjust({ ...adjust, ...patch });
    setNote('');
  }
  const movePin = (index: 0 | 1, pin: Pin) => pins && change({ pins: index ? [pins[0], pin] : [pin, pins[1]] });

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setNote('已複製');
    } catch {
      area.current?.select();
      setNote('瀏覽器不允許複製，已經選好文字，請按 Ctrl+C 或 ⌘C');
    }
  }

  async function download(list: readonly Entry[]) {
    const names = uniqueNames(list.map((entry) => `${entry.file.name.replace(/\.[^.]+$/, '') || '字幕'}.${targetOf(entry)}`));
    const files = list.map((entry, index) => new File([marked ? '\uFEFF' : '', write(entry)], names[index]!, { type: formatOf(targetOf(entry)).type }));
    if (files.length === 1) return saveFile(files[0]!);
    try {
      saveFile(new File([await zipBlobs(files.map((file) => ({ name: file.name, blob: file })))], 'subtitles.zip', { type: 'application/zip' }));
      setNote(`已下載 ${files.length} 個檔案`);
    } catch (failure) {
      setError(errorMessage(failure, '無法打包，請重試'));
    }
  }

  const timeValue = kind === 'stretch' ? '讓兩句對到指定的時間' : adjust.seconds ? `${from ? '從中間開始' : '整份'}${adjust.later ? '延後' : '提前'} ${adjust.seconds} 秒` : '不調整';
  const styled = shown && target !== shown.content.format && target !== 'txt';
  const pinFields = (index: 0 | 1) => pins && (
    <div className="field-grid">
      <label className="field">
        <span className="field__label">{index ? '接近結尾的一句' : '接近開頭的一句'}</span>
        <select className="field__input" value={pins[index].line} onChange={(event) => {
          const line = Number(event.currentTarget.value);
          movePin(index, { line, atSec: lines[line]!.startSec });
        }}>{choices}</select>
      </label>
      <ClockField label="應該在這個時間出現" value={pins[index].atSec} onChange={(atSec) => movePin(index, { ...pins[index], atSec })} />
    </div>
  );

  return (
    <>
      <Hero tool="subtitle">SRT、VTT、ASS、LRC 互轉，調整時間，修正亂碼。</Hero>
      {/* 手機認不得字幕的副檔名，照副檔名過濾會選不到。 */}
      <FilePicker what={fromVideo ? '影片' : '字幕檔'} asIs accept={fromVideo ? SUBTITLED_VIDEO_ACCEPT : canDrag() ? ACCEPT : ''} accepts={(file) => matchesAccept(file, ACCEPT) || isVideo(file)}
        formats={fromVideo ? SUBTITLED_VIDEO_NAMES : SUBTITLE_NAMES} limits={fromVideo ? '不限大小' : `一次最多 ${MAX_FILES} 個`} multiple disabled={reading !== null}
        current={entries.length ? (only ? only.file.name : `已加入 ${entries.length} 個字幕檔`) : undefined} onFiles={(files) => void addFiles(files)} />
      {shown && target && (
        <section className="panel" aria-label="字幕內容">
          <ListTools count={only ? aboutOf(only) : `${entries.length} 個字幕檔`} disabled={reading !== null} onClear={() => { replace([]); setError(''); }} />
          {!only && (
            <ol className="download-list subtitle-list">
              {entries.map((entry) => (
                <li key={entry.id}>
                  <button type="button" className="download-list__file" aria-pressed={entry === shown} onClick={() => setShownId(entry.id)}>
                    <strong>{entry.file.name}</strong>
                    <span className="muted">{aboutOf(entry)}</span>
                  </button>
                  <button type="button" className="btn btn--ghost" disabled={reading !== null} aria-label={`移除 ${entry.file.name}`} onClick={() => replace(entries.filter(({ id }) => id !== entry.id))}>移除</button>
                </li>
              ))}
            </ol>
          )}
          <label className="field">
            <span className="field__label">{only ? '做好的內容' : `做好的內容：${shown.file.name}`}</span>
            <textarea ref={area} className="field__input pdf-text" readOnly rows={8} spellCheck={false} value={text.slice(0, PREVIEW_LETTERS)} />
            {text.length > PREVIEW_LETTERS && <span className="field__hint">這裡只顯示前 {PREVIEW_LETTERS.toLocaleString()} 字，複製和下載的是全部。</span>}
          </label>
          {left && <p className="alert alert--note">{left}</p>}
          {shown.decoded.rescued && <p className="alert alert--note">這個檔案的亂碼已經存在內容裡，已還原成{encodingLabel(shown.decoded.encoding)}。看起來還是不對時，請在「文字編碼」換一種。</p>}
          {shown.content.skipped > 0 && <p className="field__hint">有 {shown.content.skipped} 句沒有文字或時間不對，沒有加入。</p>}
          {lost > 0 && <p className="alert alert--note">有 {lost} 句移到開頭以前，不會留下來。</p>}
          <div className="fold-list">
            <FoldStack part={feature?.part} others={{ time: '時間', encoding: '文字編碼' }}>
              {[
                <Fold key="time" title="調整時間" value={timeValue} changed={kind === 'stretch' || adjust.seconds > 0}>
                  {only && lines.length > 1 && (
                    <label className="field">
                      <span className="field__label">怎麼調整</span>
                      <select className="field__input" value={kind} onChange={(event) => change({ kind: event.currentTarget.value as Adjust['kind'] })}>
                        <option value="shift">每一句差的時間一樣，整份移動</option>
                        <option value="stretch">越到後面差越多，用兩句對準</option>
                      </select>
                    </label>
                  )}
                  {kind === 'shift' ? (
                    <div className="field-grid">
                      <label className="field">
                        <span className="field__label">方向</span>
                        <select className="field__input" value={adjust.later ? 'later' : 'earlier'} onChange={(event) => change({ later: event.currentTarget.value === 'later' })}>
                          <option value="later">延後，字幕太早出現</option>
                          <option value="earlier">提前，字幕太晚出現</option>
                        </select>
                      </label>
                      <SecondsField className="field" label="移動幾秒" value={adjust.seconds} min={0} max={MAX_SHIFT} onChange={(seconds) => change({ seconds: seconds ?? 0 })} />
                      {only && lines.length > 1 && (
                        <label className="field">
                          <span className="field__label">從哪一句開始</span>
                          <select className="field__input" value={from} onChange={(event) => change({ from: Number(event.currentTarget.value) })}>
                            <option value={0}>第一句（全部）</option>
                            {choices.slice(1)}
                          </select>
                        </label>
                      )}
                    </div>
                  ) : (
                    <>
                      {pinFields(0)}
                      {pinFields(1)}
                      <p className="field__hint">播放影片，記下這兩句實際說出來的時間，填在右邊；其他句子會照比例調整。</p>
                    </>
                  )}
                </Fold>,
                <Fold key="encoding" title="文字編碼" changed={encoding !== null} value={encoding ? encodingLabel(encoding) : `自動：${encodingLabel(shown.decoded.encoding)}`}>
                  <label className="field">
                    <span className="field__label">原本的編碼</span>
                    <select disabled={reading !== null} className="field__input" value={encoding ?? ''} onChange={(event) => reread((event.currentTarget.value || null) as SubtitleEncoding | null)}>
                      <option value="">自動判斷{encoding ? '' : `（${encodingLabel(shown.decoded.encoding)}）`}</option>
                      {SUBTITLE_ENCODINGS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                    </select>
                  </label>
                  <p className="field__hint">上面的內容是亂碼時，換一種試試看。存好的檔案都是 UTF-8，現在的裝置都看得懂。</p>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={marked} onChange={(event) => { setMarked(event.currentTarget.checked); setNote(''); }} />
                    <span>在檔案開頭註明是 UTF-8，電視或舊的播放器才不會顯示成亂碼</span>
                  </label>
                </Fold>,
                <Fold key="output" title="存成" value={chosen === 'same' ? `和原本一樣${only ? `（${nameOf(only.content.format)}）` : ''}` : nameOf(chosen)} changed={format !== null}>
                  <label className="field">
                    <span className="field__label">格式</span>
                    <select className="field__input" value={chosen} onChange={(event) => { setFormat(event.currentTarget.value as SubtitleFormat | 'same'); setNote(''); }}>
                      <option value="same">和原本一樣{only ? `（${nameOf(only.content.format)}）` : ''}</option>
                      {SUBTITLE_FORMATS.map(({ id, name, note: about }) => <option key={id} value={id}>{name}，{about}</option>)}
                    </select>
                  </label>
                  {styled && <p className="field__hint">{target === 'lrc' || target === 'sbv' ? '只留下文字與時間，字型、顏色和位置不會帶過去。' : '粗體、斜體和底線會留著，字型、顏色和位置不會帶過去。'}</p>}
                  {target === 'txt' && (
                    <label className="checkbox-row">
                      <input type="checkbox" checked={stamps} onChange={(event) => { setStamps(event.currentTarget.checked); setNote(''); }} />
                      <span>每句前面加上開始時間</span>
                    </label>
                  )}
                </Fold>,
              ]}
            </FoldStack>
          </div>
        </section>
      )}
      {reading ? (
        <ActionBar progress={reading.percent} status={`正在找影片裡的字幕…${reading.count > 1 ? `共 ${reading.count} 個檔案` : ''}`}>
          <button type="button" className="btn btn--secondary" onClick={() => work.current?.abort()}>取消</button>
        </ActionBar>
      ) : shown && target ? (
        <ActionBar error={error || problem} status={note || (only ? '' : `${entries.length} 個字幕檔，共 ${entries.reduce((sum, { content }) => sum + content.lines.length, 0).toLocaleString()} 句`)}>
          {only && <button type="button" className="btn btn--secondary" disabled={!text} onClick={() => void copy()}>複製文字</button>}
          {!only && <button type="button" className="btn btn--secondary" disabled={!text} onClick={() => void download([shown])}>只下載這份</button>}
          <button type="button" className="btn btn--primary" disabled={!text} onClick={() => void download(entries)}>{only ? `下載 ${nameOf(target)}` : '下載 ZIP'}</button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
