import { useContext, useEffect, useRef, useState } from 'react';
import { AUDIO_FORMATS, AUDIO_INPUT_ACCEPT, fitBitrate, usualFormat, type AudioFormatId } from '../lib/audio-format';
import { AUDIO_MERGE_GAPS, AUDIO_MERGE_MAX_FILES, AUDIO_MERGE_MAX_OUTPUT_BYTES, planAudioMerge, type AudioInfo } from '../lib/audio-merge-plan';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import type { DenoiseLevel } from '../lib/denoise';
import { formatDuration } from '../lib/video-compress';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { AudioFormatFields, DenoiseField, useAudioFormats, VolumeField, type VolumeChoice } from './AudioFormatFields';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { ModuleIcon } from './ModuleIcon';
import { ListTools, SortableCards, sortByName } from './SortableCards';
import { ToolActive } from './ToolPane';

type Entry = { id: number; file: File; info: AudioInfo };
/** `formatId` 是 null 時由瀏覽器支援的格式決定。 */
type Options = { gapSec: number; formatId: AudioFormatId | null; bitrate: number; volume: VolumeChoice; denoise: DenoiseLevel | null };
type Result = { url: string; file: File };

/** 把多段聲音依序接成一段。 */
export function AudioMerge() {
  const active = useContext(ToolActive);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [options, setOptions] = useState<Options>({ gapSec: 0, formatId: null, bitrate: 128_000, volume: 'original', denoise: null });
  const supported = useAudioFormats();
  const [reading, setReading] = useState<{ done: number; total: number } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  /** 正在試聽哪一段。 */
  const [playing, setPlaying] = useState<number | null>(null);
  const player = useRef<{ audio: HTMLAudioElement; url: string } | null>(null);
  const nextId = useRef(0);
  /** 取消或離開後，先前的工作就不能再更新畫面。 */
  const run = useRef(0);
  const abort = useRef<(() => void) | null>(null);
  const busy = reading !== null || progress !== null;
  const resultUrl = result?.url;

  function stopPlaying() {
    if (!player.current) return;
    const { audio, url } = player.current;
    player.current = null;
    audio.pause();
    URL.revokeObjectURL(url);
    setPlaying(null);
  }

  useEffect(() => () => {
    run.current++;
    abort.current?.();
    stopPlaying();
  }, []);
  useEffect(() => {
    if (!active) stopPlaying();
  }, [active]);
  useEffect(() => () => {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
  }, [resultUrl]);

  const unsupported = typeof AudioDecoder === 'undefined';
  const formatId = options.formatId ?? usualFormat(supported);
  const bitrate = fitBitrate(formatId, options.bitrate);
  const format = AUDIO_FORMATS.find(({ id }) => id === formatId)!;
  const plan = planAudioMerge(entries.map(({ info }) => info), options.gapSec, formatId, bitrate);
  const tooLarge = plan.estimatedBytes > AUDIO_MERGE_MAX_OUTPUT_BYTES;

  function outdate(note = '') {
    setResult(null);
    setError('');
    setMessage(note);
  }

  function change(patch: Partial<Options>) {
    setOptions((current) => ({ ...current, ...patch }));
    outdate();
  }

  function replaceEntries(next: Entry[], note = '') {
    if (!next.some(({ id }) => id === playing)) stopPlaying();
    setEntries(next);
    outdate(note);
  }

  async function addFiles(files: File[]) {
    if (entries.length + files.length > AUDIO_MERGE_MAX_FILES) {
      setError(`最多 ${AUDIO_MERGE_MAX_FILES} 段音訊`);
      return;
    }
    const current = ++run.current;
    const added: Entry[] = [];
    const problems: string[] = [];
    setError('');
    for (const [index, file] of files.entries()) {
      setReading({ done: index, total: files.length });
      try {
        const { inspectAudio } = await import('../lib/audio-merge');
        const info = await inspectAudio(file);
        if (run.current !== current) return;
        added.push({ id: ++nextId.current, file, info });
      } catch (failure) {
        if (run.current !== current) return;
        problems.push(`${file.name}：${errorMessage(failure, '無法讀取，檔案可能損壞，或這個瀏覽器不支援它的格式')}`);
      }
    }
    setReading(null);
    if (added.length > 0) replaceEntries([...entries, ...added]);
    setError(problems.join('\n'));
  }

  function play({ id, file }: Entry) {
    stopPlaying();
    const url = URL.createObjectURL(file);
    const audio = new Audio(url);
    player.current = { audio, url };
    setPlaying(id);
    audio.onended = stopPlaying;
    audio.play().catch(() => {
      if (player.current?.audio !== audio) return;
      stopPlaying();
      setError(`${file.name}：這個瀏覽器無法試聽，但仍然可以合併`);
    });
  }

  async function merge() {
    const current = ++run.current;
    stopPlaying();
    outdate();
    setProgress(0);
    try {
      const { mergeAudio } = await import('../lib/audio-merge');
      if (run.current !== current) return;
      const merged = await mergeAudio({
        clips: entries,
        gapSec: options.gapSec,
        format: formatId,
        bitrate,
        denoise: options.denoise,
        loudness: typeof options.volume === 'number' ? options.volume : null,
        sampleRate: plan.sampleRate,
        channels: plan.channels,
        onProgress: (percent) => { if (run.current === current) setProgress(percent); },
        registerAbort: (stop) => { abort.current = stop; },
      });
      if (run.current !== current || !merged) return;
      const file = new File([merged], `${entries[0]!.file.name.replace(/\.[^.]+$/, '') || 'audio'}-merged.${format.extension}`, { type: format.mimeType });
      setResult({ url: URL.createObjectURL(file), file });
    } catch (failure) {
      if (run.current === current) setError(errorMessage(failure, '無法合併音訊，請重試，或改用其他輸出格式'));
    } finally {
      if (run.current === current) {
        abort.current = null;
        setProgress(null);
      }
    }
  }

  function cancel() {
    run.current++;
    abort.current?.();
    abort.current = null;
    setReading(null);
    setProgress(null);
    setMessage('已取消');
  }

  const summary = `${entries.length} 段音訊，共 ${formatDuration(plan.durationSec)}`;
  const shownError = error
    || (tooLarge ? `預估 ${formatBytes(plan.estimatedBytes)}，超過 ${formatBytes(AUDIO_MERGE_MAX_OUTPUT_BYTES)} 的上限。請${formatId === 'wav' ? '改用 MP3 或 M4A，或' : ''}移除幾段音訊。` : '');
  return (
    <>
      <Hero tool="audio-merge">把多段錄音或音樂依序接成一段，格式不同也能合併。可以試聽、調整順序，並在每段之間留空白。</Hero>
      {unsupported && <p role="alert" className="alert alert--error">這個瀏覽器無法合併音訊，請更新瀏覽器，或改用電腦版的 Chrome 或 Edge。</p>}
      <FilePicker what="音訊" accept={AUDIO_INPUT_ACCEPT} formats="MP3、WAV、M4A、OGG、FLAC 等瀏覽器能播放的格式" multiple
        limits={`最多 ${AUDIO_MERGE_MAX_FILES} 段`} disabled={busy || unsupported}
        current={entries.length ? `已加入 ${entries.length} 段音訊` : undefined} onFiles={(files) => void addFiles(files)} />
      <section className="panel" aria-label="合併設定" aria-busy={busy} hidden={!entries.length}>
        {entries.length > 0 && <>
          <div className="field-grid">
            <label className="field">
              <span className="field__label">每段之間</span>
              <select className="field__input" value={options.gapSec} disabled={busy} onChange={(event) => change({ gapSec: Number(event.currentTarget.value) })}>
                {AUDIO_MERGE_GAPS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
          <Fold title="格式、雜音與音量" value={[
            AUDIO_FORMATS.find(({ id }) => id === formatId)!.name, options.denoise && '去除雜音', typeof options.volume === 'number' && '統一音量',
          ].filter(Boolean).join(' · ')}>
            <div className="field-grid">
              <AudioFormatFields id="audio-merge-format" formatId={formatId} bitrate={bitrate} supported={supported} disabled={busy} onChange={change} />
              <DenoiseField value={options.denoise} disabled={busy} onChange={(denoise) => change({ denoise })} />
              <VolumeField value={options.volume} disabled={busy} hint="每一段會一樣大聲，太大聲的瞬間會自動壓低。" onChange={(volume) => change({ volume })} />
            </div>
          </Fold>
          {result && <audio controls preload="metadata" src={result.url} aria-label="合併後的音訊" className="video-result__audio" />}
          <ListTools count={`${summary}，約 ${formatBytes(plan.estimatedBytes)}`} disabled={busy}
            onSort={entries.length > 1 ? () => replaceEntries(sortByName(entries), '已依檔名排序') : undefined} onClear={() => replaceEntries([])} />
          <SortableCards items={entries} label="音訊順序" unit="段" disabled={busy} nameOf={({ file }) => file.name} onChange={replaceEntries}
            renderThumbnail={() => <span className="pdf-page__sheet audio-card"><ModuleIcon id="audio" /></span>}
            renderActions={(entry, position) => (
              <button type="button" className="btn btn--secondary" disabled={busy} aria-label={`${playing === entry.id ? '停止' : '試聽'}第 ${position} 段`}
                onClick={() => (playing === entry.id ? stopPlaying() : play(entry))}>{playing === entry.id ? '停止' : '試聽'}</button>
            )}
            renderDetails={({ file, info }) => (
              <p className="pdf-page__name" title={file.name}>
                <span>{file.name}</span>
                <span>{formatDuration(info.durationSec)}</span>
              </p>
            )} />
        </>}
      </section>
      {entries.length > 0 || reading ? (
        <ActionBar error={shownError} progress={progress}
          status={reading ? `正在讀取 ${reading.done + 1}／${reading.total} 段…`
            : progress !== null ? `處理中 ${progress}%`
              : result ? `完成，${formatBytes(result.file.size)}` : message || (entries.length === 1 ? '請再加入至少一段音訊' : summary)}>
          {entries.length > 0 && (
            <button type="button" className={`btn ${result ? 'btn--secondary' : 'btn--primary'}`}
              disabled={busy || entries.length < 2 || unsupported || tooLarge} onClick={() => void merge()}>合併音訊</button>
          )}
          {busy && <button type="button" className="btn btn--secondary" onClick={cancel}>取消</button>}
          {result && <ContinueButton onUse={(deliver) => deliver(result.file)} />}
          {result && <a className="btn btn--primary" href={result.url} download={result.file.name}>下載 {format.name}</a>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error merge-errors">{error}</p>}
    </>
  );
}
