import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { detectFastFormats, formatDuration, formatTimestamp, VIDEO_INPUT_ACCEPT, type VideoOutputFormatId } from '../lib/video-compress';
import {
  clipSeconds, MERGE_FORMATS, MERGE_MAX_FILES, MERGE_MAX_OUTPUT_BYTES, MERGE_QUALITIES, MERGE_SIZES, planMerge,
  type MergeQuality, type MergeSize,
} from '../lib/video-merge-plan';
import { describeCopyProblem, type CopySpec } from '../lib/video-copy-plan';
import type { VideoRunResult } from '../lib/video-runner';
import { NO_TRANSITION, TRANSITION_SECONDS, TRANSITIONS, type Transition, type TransitionKind } from '../lib/video-transition';
import { ActionBar } from './ActionBar';
import { VolumeField } from './AudioFormatFields';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { ModeSwitch } from './ModeSwitch';
import { LazyThumbnail, ListTools, SortableCards, sortByName } from './SortableCards';
import { useEntry, usePresets } from './ToolPane';
import { TrimDialog } from './TrimDialog';
import { clipKey, useVideoClips, type VideoClip } from './useVideoClips';

type Entry = VideoClip & { copy: CopySpec | null };
type Options = { prefersCopy: boolean; size: MergeSize; fit: 'contain' | 'cover'; quality: MergeQuality; formatId: VideoOutputFormatId; keepAudio: boolean; loudness: number | null; transition: Transition };

const MODES = [
  { id: 'copy', title: '直接接合', desc: '畫質不變，也快很多，不能加轉場' },
  { id: 'encode', title: '重新壓縮', desc: '可以加轉場，改尺寸、畫質、格式與音量' },
] as const;

const toClips = (entries: readonly Entry[]) => entries.map(({ file, info, trim }) => ({ bytes: file.size, info, trim }));
/** 說明轉場對長度與聲音的影響。 */
function describeTransition({ kind, seconds }: Transition, joins: readonly number[], keepAudio: boolean): string {
  const lost = joins.reduce((sum, each) => sum + each, 0);
  return [
    ...(kind === 'black' ? [keepAudio ? '聲音也會先變小再變大' : '總長不變'] : [
      lost > 0 ? `前後兩部會重疊，總長少 ${Number(lost.toFixed(1))} 秒` : '前後兩部會重疊',
      ...(keepAudio ? ['聲音也一起換過去'] : []),
    ]),
    ...(joins.some((each) => each < seconds) ? ['太短的影片，轉場會縮短'] : []),
  ].join('；');
}
async function complete(clip: VideoClip): Promise<Entry> {
  return { ...clip, copy: await import('../lib/video-copy').then(({ readCopySpec }) => readCopySpec(clip.file)).catch(() => null) };
}

/** 把多部影片依序接成一部。 */
export function VideoMerge() {
  const [options, setOptions] = useState<Options>({ prefersCopy: true, size: 'first', fit: 'contain', quality: 'high', formatId: 'mp4-h264', keepAudio: true, loudness: null, transition: { kind: 'none', seconds: 1 } });
  /** 還在偵測時是 null。 */
  const [formats, setFormats] = useState<ReadonlySet<VideoOutputFormatId> | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<VideoRunResult | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  /** 正在剪哪一部。 */
  const [trimming, setTrimming] = useState<number | null>(null);
  /** 取消或離開後，先前的工作就不能再更新畫面。 */
  const run = useRef(0);
  const abort = useRef<(() => void) | null>(null);
  const { clips: entries, reading, add: addFiles, replace: replaceEntries, trim: applyTrim, thumbnail, stopReading } = useVideoClips<Entry>({
    max: MERGE_MAX_FILES, complete, onChange: outdate, onError: setError,
  });
  const busy = reading !== null || progress !== null;
  const resultUrl = result?.url;

  useEffect(() => {
    void detectFastFormats().then((supported) => {
      setFormats(supported);
      const usable = MERGE_FORMATS.find(({ id }) => supported.has(id));
      if (usable) setOptions((current) => (supported.has(current.formatId) ? current : { ...current, formatId: usable.id }));
    });
  }, []);
  useEffect(() => () => {
    run.current++;
    abort.current?.();
  }, []);
  useEffect(() => () => {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
  }, [resultUrl]);

  // 加轉場一定要重新壓縮，所以一起切過去。
  useEntry(busy, usePresets({
    transition: (on) => change({ prefersCopy: !on, transition: { ...options.transition, kind: on ? 'fade' : 'none' } }),
  }, entries.length > 0));

  const unsupported = formats !== null && !MERGE_FORMATS.some(({ id }) => formats.has(id));
  const copyProblem = describeCopyProblem(entries, options.keepAudio);
  /** 規格相同時預設直接接合。 */
  const copying = options.prefersCopy && !copyProblem;
  const transition = copying ? NO_TRANSITION : options.transition;
  const plan = planMerge(toClips(entries), options.size, options.quality, options.keepAudio, transition);
  const outputBytes = copying ? entries.reduce((sum, { file }) => sum + file.size, 0) : plan.estimatedBytes;
  const tooLarge = outputBytes > MERGE_MAX_OUTPUT_BYTES;
  const firstSize = planMerge(toClips(entries.slice(0, 1)), 'first', 'high', false);

  function outdate(note = '') {
    setResult(null);
    setError('');
    setMessage(note);
  }

  function change(patch: Partial<Options>) {
    setOptions((current) => ({ ...current, ...patch }));
    outdate();
  }

  async function merge() {
    const current = ++run.current;
    outdate();
    setProgress(0);
    try {
      const [{ mergeVideos }, { joinVideos }] = await Promise.all([import('../lib/video-merge'), import('../lib/video-copy')]);
      if (run.current !== current) return;
      const control = {
        onProgress: (percent: number) => { if (run.current === current) setProgress(percent); },
        registerAbort: (stop: () => void) => { abort.current = stop; },
      };
      const merged = await (copying
        ? joinVideos({ files: entries.map(({ file }) => file), extension: entries[0]!.copy!.extension, keepAudio: options.keepAudio, ...control })
        : mergeVideos({
          clips: entries.map(({ file, trim }) => ({ file, trim })),
          formatId: options.formatId,
          width: plan.width,
          height: plan.height,
          fit: options.fit,
          videoBitsPerSecond: plan.videoBitsPerSecond,
          audioBitsPerSecond: plan.audioBitsPerSecond,
          loudness: options.keepAudio ? options.loudness : null,
          transition,
          ...control,
        }));
      if (run.current === current) setResult(merged);
      else if (merged) URL.revokeObjectURL(merged.url);
    } catch (failure) {
      if (run.current === current) setError(errorMessage(failure, copying ? '無法直接接合，請改選「重新壓縮」' : '無法合併影片，請重試，或改選較小的尺寸或其他格式'));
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
    stopReading();
    setProgress(null);
    setMessage('已取消');
  }

  const more = [
    options.fit === 'contain' ? '留黑邊' : '填滿', MERGE_QUALITIES.find(({ id }) => id === options.quality)!.label.replace(/（.*/, ''),
    MERGE_FORMATS.find(({ id }) => id === options.formatId)!.shortLabel, ...(options.keepAudio && options.loudness !== null ? ['調整音量'] : []),
  ].join('、');
  const trimmingEntry = entries.find(({ id }) => id === trimming);
  const summary = `${entries.length} 部影片，共 ${formatDuration(plan.durationSec)}`;
  const shownError = error
    || (tooLarge ? `預估 ${formatBytes(outputBytes)}，超過 ${formatBytes(MERGE_MAX_OUTPUT_BYTES)} 的上限。請${copying ? '改選「重新壓縮」' : '降低畫質、選較小的尺寸'}，或移除幾部影片。` : '');
  return (
    <>
      <Hero tool="video-merge">把多部影片依序接成一部。可以調整順序、剪掉每部的頭尾，尺寸或格式不同也能合併；規格相同時直接接合，畫質不變。</Hero>
      {unsupported && <p role="alert" className="alert alert--error">這個瀏覽器無法合併影片，請更新瀏覽器，或改用電腦版的 Chrome 或 Edge。</p>}
      <FilePicker what="影片" accept={VIDEO_INPUT_ACCEPT} formats="MP4、MOV、WebM、MKV、MTS 等瀏覽器能播放的影片" multiple
        limits={`最多 ${MERGE_MAX_FILES} 部`} disabled={busy || unsupported}
        current={entries.length ? `已加入 ${entries.length} 部影片` : undefined} onFiles={(files) => void addFiles(files)} />
      <section className="panel" aria-label="合併設定" aria-busy={busy} hidden={!entries.length}>
        {entries.length > 0 && <>
          <ModeSwitch label="合併方式" value={copying ? 'copy' : 'encode'} disabled={busy}
            modes={MODES.map((mode) => ({ ...mode, disabled: mode.id === 'copy' && copyProblem !== null }))}
            onChange={(mode) => change({ prefersCopy: mode === 'copy' })} />
          {(copying || copyProblem) && (
            <p className="muted">
              {copyProblem ?? `輸出 ${entries[0]!.info.width} × ${entries[0]!.info.height} 的 ${entries[0]!.copy!.extension === 'mp4' ? 'MP4' : 'WebM'}，約 ${formatBytes(outputBytes)}`}
            </p>
          )}
          {!copying && <fieldset className="field-grid" disabled={busy}>
            <label className="field">
              <span className="field__label">兩部之間</span>
              <select className="field__input" value={transition.kind}
                onChange={(event) => change({ transition: { ...transition, kind: event.currentTarget.value as TransitionKind } })}>
                {TRANSITIONS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            {transition.kind !== 'none' && (
              <label className="field">
                <span className="field__label">轉場長度</span>
                <select className="field__input" value={transition.seconds} onChange={(event) => change({ transition: { ...transition, seconds: Number(event.currentTarget.value) } })}>
                  {TRANSITION_SECONDS.map((seconds) => <option key={seconds} value={seconds}>{seconds} 秒</option>)}
                </select>
                <span className="field__hint">{describeTransition(transition, plan.joins, options.keepAudio)}</span>
              </label>
            )}
            <label className="field">
              <span className="field__label">輸出尺寸</span>
              <select className="field__input" value={options.size} onChange={(event) => change({ size: event.currentTarget.value as MergeSize })}>
                {MERGE_SIZES.map(({ id, label }) => (
                  <option key={id} value={id}>{id === 'first' ? `${label}（${firstSize.width} × ${firstSize.height}）` : label}</option>
                ))}
              </select>
            </label>
          </fieldset>}
          {!copying && (
            <Fold title="其他設定" value={more}>
              <fieldset className="field-grid" disabled={busy}>
                <label className="field">
                  <span className="field__label">比例不同的影片</span>
                  <select className="field__input" value={options.fit} onChange={(event) => change({ fit: event.currentTarget.value as Options['fit'] })}>
                    <option value="contain">完整放入，周圍留黑邊</option>
                    <option value="cover">填滿，裁掉超出的部分</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">畫質</span>
                  <select className="field__input" value={options.quality} onChange={(event) => change({ quality: event.currentTarget.value as MergeQuality })}>
                    {MERGE_QUALITIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                  </select>
                  <span className="field__hint">預估約 {formatBytes(plan.estimatedBytes)}</span>
                </label>
                <label className="field">
                  <span className="field__label">輸出格式</span>
                  <select className="field__input" value={options.formatId} onChange={(event) => change({ formatId: event.currentTarget.value as VideoOutputFormatId })}>
                    {MERGE_FORMATS.map(({ id, label }) => <option key={id} value={id} disabled={formats !== null && !formats.has(id)}>{label}</option>)}
                  </select>
                </label>
                {options.keepAudio && <VolumeField value={options.loudness ?? 'original'} disabled={busy} hint="每一部會一樣大聲，太大聲的瞬間會自動壓低。"
                  onChange={(value) => change({ loudness: typeof value === 'number' ? value : null })} />}
              </fieldset>
            </Fold>
          )}
          <label className="checkbox-row">
            <input type="checkbox" checked={options.keepAudio} disabled={busy} onChange={(event) => change({ keepAudio: event.currentTarget.checked })} />
            保留聲音
          </label>
          {result && (
            <figure className="merge-result">
              <video controls playsInline preload="metadata" src={result.url} aria-label="合併後的影片" />
              <figcaption className="muted">
                {result.outputWidth} × {result.outputHeight} · {formatDuration(plan.durationSec)} · {formatBytes(result.byteLength)}
              </figcaption>
            </figure>
          )}
          <ListTools count={summary} disabled={busy}
            onSort={entries.length > 1 ? () => replaceEntries(sortByName(entries), '已依檔名排序') : undefined} onClear={() => replaceEntries([])} />
          <SortableCards items={entries} label="影片順序" unit="部" disabled={busy} nameOf={({ file }) => file.name}
            onChange={replaceEntries}
            renderThumbnail={(entry) => <LazyThumbnail key={clipKey(entry)} name={entry.file.name} load={(isWanted) => thumbnail(entry, isWanted)} />}
            renderActions={(entry, position) => (
              <button type="button" className="btn btn--secondary" disabled={busy} aria-label={`剪第 ${position} 部的頭尾`}
                onClick={() => setTrimming(entry.id)}>剪頭尾</button>
            )}
            renderDetails={({ file, info, trim }) => (
              <>
                <p className="pdf-page__name" title={file.name}>
                  <span>{file.name}</span>
                  <span>{formatDuration(clipSeconds({ info, trim }))}</span>
                </p>
                <p className="merge-meta">
                  {info.width} × {info.height}
                  {trim && <span>{formatTimestamp(trim.startSec)} – {formatTimestamp(trim.endSec)}</span>}
                  {options.keepAudio && !info.audioDecodable && <span>{info.hasAudio ? '聲音無法讀取，合併後會是靜音' : '沒有聲音'}</span>}
                </p>
              </>
            )} />
        </>}
      </section>
      {entries.length > 0 || reading ? (
        <ActionBar error={shownError} progress={progress}
          status={reading ? `正在讀取 ${reading.done + 1}／${reading.total} 部…`
            : progress !== null ? `處理中 ${progress}%`
              : result ? `完成，${formatBytes(result.byteLength)}` : message || (entries.length === 1 ? '請再加入至少一部影片' : summary)}>
          {entries.length > 0 && (
            <button type="button" className={`btn ${result ? 'btn--secondary' : 'btn--primary'}`}
              disabled={busy || entries.length < 2 || formats === null || unsupported || tooLarge} onClick={() => void merge()}>合併影片</button>
          )}
          {busy && <button type="button" className="btn btn--secondary" onClick={cancel}>取消</button>}
          {result && <ContinueButton onUse={(deliver) => deliver(new File([result.blob], result.fileName, { type: result.blob.type }))} />}
          {result && <a className="btn btn--primary" href={result.url} download={result.fileName}>下載 {result.mimeType === 'video/mp4' ? 'MP4' : 'WebM'}</a>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error merge-errors">{error}</p>}
      {trimmingEntry && (
        <TrimDialog file={trimmingEntry.file} durationSec={trimmingEntry.info.durationSec} trim={trimmingEntry.trim}
          onApply={(trim) => {
            setTrimming(null);
            applyTrim(trimmingEntry.id, trim);
          }} onClose={() => setTrimming(null)} />
      )}
    </>
  );
}
