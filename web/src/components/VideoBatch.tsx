import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes, formatSavings, uniqueNames } from '../lib/format';
import { keepAwake } from '../lib/keep-awake';
import { saveFile } from '../lib/save-file';
import {
  describeBatchProblem, describeRemaining, processBatchVideo, settingsKey, type BatchResult, type BatchSettings,
} from '../lib/video-batch';
import {
  COMPRESSION_PERCENT_PRESETS, detectFastFormats, formatDuration, getDefaultSupportedFormat, pickVideoFormatMime, TARGET_MB_PRESETS,
  VIDEO_FPS_PRESETS, VIDEO_INPUT_ACCEPT, VIDEO_OUTPUT_FORMATS, VIDEO_RES_PRESETS, VIDEO_SPEED_PRESETS, type VideoOutputFormatId,
} from '../lib/video-compress';
import { describeVideoProblem, type VideoInfo } from '../lib/video-problem';
import type { SizeStage } from '../lib/video-target';
import { ZIP_MAX_BYTES, zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { AudioFormatFields, useAudioFormats } from './AudioFormatFields';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { ModeSwitch } from './ModeSwitch';
import { NumberField } from './NumberField';
import { LazyThumbnail, ListTools, sortByName } from './SortableCards';
import { useEntryMode } from './ToolPane';

const MAX_FILES = 50;
const KINDS = [
  { id: 'video', title: '壓縮與轉檔', desc: '縮小檔案、轉換格式' },
  { id: 'audio', title: '取出音訊', desc: '存成 M4A、Opus 或無損 WAV' },
] as const;

const COMPRESSIONS: ReadonlyArray<{ id: BatchSettings['compression']; label: string }> = [
  { id: 'percent', label: '依原檔比例' },
  { id: 'size', label: '每部不超過指定大小' },
  { id: 'source', label: '原畫質' },
];

/** 選了壓縮方式之後，解析度與影格率一起換成適合的值，和「影片壓縮與轉檔」相同。 */
const PICTURE_DEFAULTS: Record<BatchSettings['compression'], Pick<BatchSettings, 'maxWidth' | 'fps'>> = {
  percent: { maxWidth: 1280, fps: 30 }, size: { maxWidth: 0, fps: 0 }, source: { maxWidth: 0, fps: 0 },
};

interface Entry {
  id: number;
  file: File;
  info: VideoInfo;
  result: BatchResult | null;
  /** 產生 `result` 時的設定。 */
  resultKey: string;
  error: string;
  /** 失敗時的設定；換了設定就值得再試。 */
  errorKey: string;
}

interface VideoBatchProps {
  wasmReady: boolean;
  encodeWav: (pcm: ArrayBuffer, sampleRate: number, channels: number) => Promise<ArrayBuffer>;
}

interface Progress {
  id: number;
  /** 第幾部，從 1 開始。 */
  number: number;
  total: number;
  percent: number;
  stage: SizeStage;
  overall: number;
  remaining: string;
}

const asFile = ({ blob, fileName, mimeType }: BatchResult, name = fileName) => new File([blob], name, { type: mimeType });

/** 多部影片套用同一組設定，依序處理。 */
export default function VideoBatch({ wasmReady, encodeWav }: VideoBatchProps) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [settings, setSettings] = useState<Omit<BatchSettings, 'audioFormatId'> & { audioFormatId: BatchSettings['audioFormatId'] | null }>(() => ({
    kind: 'video', compression: 'percent', targetPercent: 60, targetMb: 25, formatId: getDefaultSupportedFormat(), ...PICTURE_DEFAULTS.percent,
    speed: 1, keepAudio: true, audioFormatId: null, audioBitrate: 128_000,
  }));
  /** 還在偵測時是 null。 */
  const [fastFormats, setFastFormats] = useState<ReadonlySet<VideoOutputFormatId> | null>(null);
  const [reading, setReading] = useState<{ done: number; total: number } | null>(null);
  const [working, setWorking] = useState<Progress | null>(null);
  const [zipping, setZipping] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const audioFormats = useAudioFormats();
  const nextId = useRef(0);
  /** 取消或離開後，先前的工作就不能再更新畫面。 */
  const run = useRef(0);
  const abort = useRef<(() => void) | null>(null);
  const latest = useRef(entries);
  latest.current = entries;
  const thumbnails = useRef(new Map<number, string>());
  const processing = working !== null;
  const busy = reading !== null || processing || zipping;

  useEntryMode(KINDS, busy, (kind) => change({ kind }));

  useEffect(() => {
    void detectFastFormats().then((formats) => {
      setFastFormats(formats);
      const usable = VIDEO_OUTPUT_FORMATS.find(({ id }) => formats.has(id));
      // 邊播邊錄要花和影片一樣長的時間，一次處理多部時優先選能直接轉檔的格式。
      if (usable) setSettings((current) => (formats.has(current.formatId) ? current : { ...current, formatId: usable.id }));
    });
  }, []);
  useEffect(() => () => {
    run.current++;
    abort.current?.();
    for (const url of thumbnails.current.values()) URL.revokeObjectURL(url);
    thumbnails.current.clear();
    for (const { result } of latest.current) if (result) URL.revokeObjectURL(result.url);
  }, []);
  useEffect(() => {
    if (!processing) return;
    const release = keepAwake();
    // 處理可能要很久，不小心關掉分頁時先問一聲。
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => {
      release();
      window.removeEventListener('beforeunload', warn);
    };
  }, [processing]);

  const applied: BatchSettings = { ...settings, audioFormatId: settings.audioFormatId ?? (audioFormats.has('m4a') ? 'm4a' : 'wav') };
  const key = settingsKey(applied);
  const problems = new Map(entries.map(({ id, file, info }) => [id, describeBatchProblem(file, info, applied)]));
  const isDone = ({ result, resultKey }: Entry) => result !== null && resultKey === key;
  const hasFailed = (entry: Entry) => entry.errorKey === key && entry.error !== '';
  const waiting = entries.filter((entry) => !problems.get(entry.id) && !isDone(entry));
  const failed = waiting.filter(hasFailed);
  const blocked = entries.filter(({ id }) => problems.get(id));
  const finished = entries.filter(({ result }) => result !== null);
  const outdated = finished.filter((entry) => !isDone(entry));
  /** 換了設定之後，只下載新的結果；都還沒重做時才是先前的那些。 */
  const ready = finished.length > outdated.length ? finished.filter(isDone) : finished;
  const bytesBefore = ready.reduce((sum, { file }) => sum + file.size, 0);
  const bytesAfter = ready.reduce((sum, { result }) => sum + result!.byteLength, 0);

  function change(patch: Partial<BatchSettings>) {
    setSettings((current) => ({ ...current, ...patch }));
    setMessage('');
    setError('');
  }

  const update = (id: number, patch: Partial<Entry>) => setEntries((current) => current.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));

  function remove(removed: readonly Entry[], note: string) {
    const ids = new Set(removed.map(({ id }) => id));
    for (const { id, result } of removed) {
      if (result) URL.revokeObjectURL(result.url);
      const thumbnail = thumbnails.current.get(id);
      if (thumbnail) URL.revokeObjectURL(thumbnail);
      thumbnails.current.delete(id);
    }
    setEntries(entries.filter(({ id }) => !ids.has(id)));
    setError('');
    setMessage(note);
  }

  async function addFiles(files: File[]) {
    setMessage('');
    if (entries.length + files.length > MAX_FILES) {
      setError(`最多 ${MAX_FILES} 部影片`);
      return;
    }
    const current = ++run.current;
    const unreadable: string[] = [];
    setError('');
    for (const [index, file] of files.entries()) {
      setReading({ done: index, total: files.length });
      const info = await import('../lib/video-fast').then(({ inspectVideo }) => inspectVideo(file)).catch(() => null);
      if (run.current !== current) return;
      if (info) setEntries((existing) => [...existing, { id: ++nextId.current, file, info, result: null, resultKey: '', error: '', errorKey: '' }]);
      else unreadable.push(`${file.name}：${describeVideoProblem(null).message}`);
    }
    setReading(null);
    setError(unreadable.join('\n'));
  }

  async function thumbnail({ id, file }: Entry, isWanted: () => boolean) {
    const ready = thumbnails.current.get(id);
    if (ready) return ready;
    const url = await import('../lib/video-merge').then(({ videoThumbnail }) => videoThumbnail(file, null, isWanted));
    if (url) thumbnails.current.set(id, url);
    return url;
  }

  async function start() {
    const current = ++run.current;
    const isCurrent = () => run.current === current;
    const totalSec = waiting.reduce((sum, { info }) => sum + info.durationSec, 0) || 1;
    const startedAt = performance.now();
    let doneSec = 0;
    let overall = 0;
    setMessage('');
    setError('');
    for (const [index, { id, file, info, result: previous }] of waiting.entries()) {
      let stage: SizeStage = 'encoding';
      let percent = 0;
      const show = () => {
        if (!isCurrent()) return;
        // 超過大小要重做時，這一部的進度會歸零，整體進度不往回走。
        overall = Math.max(overall, (doneSec + (info.durationSec * percent) / 100) / totalSec);
        setWorking({ id, number: index + 1, total: waiting.length, percent, stage, overall, remaining: describeRemaining(performance.now() - startedAt, overall) });
      };
      show();
      try {
        const result = await processBatchVideo(file, info, applied, {
          fastFormats: fastFormats!,
          encodeWav,
          onProgress: (next) => { percent = next; show(); },
          onStage: (next) => { stage = next; show(); },
          registerAbort: (stop) => { abort.current = stop; },
        });
        if (!isCurrent()) {
          if (result) URL.revokeObjectURL(result.url);
          return;
        }
        if (result) {
          if (previous) URL.revokeObjectURL(previous.url);
          update(id, { result, resultKey: key, error: '', errorKey: '' });
        }
      } catch (failure) {
        // 一部失敗不影響其他部。
        if (!isCurrent()) return;
        update(id, { error: errorMessage(failure, '無法處理這部影片，請改選其他輸出格式'), errorKey: key });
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

  async function downloadAll() {
    if (ready.length === 1) return saveFile(asFile(ready[0]!.result!));
    setZipping(true);
    setError('');
    try {
      const names = uniqueNames(ready.map(({ result }) => result!.fileName));
      const zip = await zipBlobs(ready.map(({ result }, index) => ({ name: names[index]!, blob: result!.blob })));
      saveFile(new File([zip], applied.kind === 'audio' ? 'media-craft-audio.zip' : 'media-craft-videos.zip', { type: zip.type }));
    } catch {
      setError('無法打包 ZIP，請逐部下載');
    } finally {
      setZipping(false);
    }
  }

  const tooLargeToZip = ready.length > 1 && bytesAfter > ZIP_MAX_BYTES * 0.999;
  const counts = [
    finished.length > outdated.length && `已完成 ${finished.length - outdated.length} 部`,
    failed.length > 0 && `${failed.length} 部失敗`,
    waiting.length > failed.length && `${waiting.length - failed.length} 部待處理`,
    blocked.length > 0 && `${blocked.length} 部無法處理`,
  ].filter(Boolean).join('，');
  const status = reading ? `正在讀取 ${reading.done + 1}／${reading.total} 部…`
    : working ? `處理中 ${Math.round(working.overall * 100)}%，第 ${working.number}／${working.total} 部${working.stage === 'encoding' ? '' : working.stage === 'sampling' ? '，正在決定畫質' : '，超過上限，降低畫質重做'}${working.remaining}`
    : (
      <>
        <strong>{[message, counts].filter(Boolean).join('。')}</strong>
        {ready.length > 0 && <span className="muted">{formatBytes(bytesBefore)} → {formatBytes(bytesAfter)}{applied.kind === 'video' && `（${formatSavings(bytesBefore, bytesAfter).label}）`}</span>}
      </>
    );
  const recordsLive = applied.kind === 'video' && fastFormats !== null && !fastFormats.has(applied.formatId);
  const moreSummary = [
    VIDEO_RES_PRESETS.find(({ value }) => value === settings.maxWidth)!.label.replace(/（.*/, ''),
    settings.fps ? `${settings.fps} fps` : '原影格率',
    settings.speed === 1 ? '原速' : `${settings.speed}x`,
    !settings.keepAudio && '沒有聲音',
  ].filter(Boolean).join(' · ');

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">批次處理影片</h1>
        <p className="hero__desc">多部影片套用同一組設定，一次壓縮、轉檔或取出音訊。依序處理，其中一部失敗也不影響其他部。檔案不會離開你的裝置。</p>
      </section>
      <FilePicker what="影片" accept={VIDEO_INPUT_ACCEPT} formats="MP4、MOV、WebM、MKV 等瀏覽器能播放的影片" multiple
        limits={`最多 ${MAX_FILES} 部`} disabled={busy}
        current={entries.length ? `已加入 ${entries.length} 部影片` : undefined} onFiles={(files) => void addFiles(files)} />

      <section className="panel controls" aria-label="套用到每一部的設定">
        <ModeSwitch label="要做什麼" modes={KINDS} value={settings.kind} disabled={busy} onChange={(kind) => change({ kind })} />
        {settings.kind === 'audio' ? (
          <div className="controls-grid">
            <AudioFormatFields id="batch-audio-format" formatId={applied.audioFormatId} bitrate={settings.audioBitrate} supported={audioFormats} disabled={busy}
              onChange={({ formatId, bitrate }) => change({ ...(formatId && { audioFormatId: formatId }), ...(bitrate && { audioBitrate: bitrate }) })} />
          </div>
        ) : (
          <fieldset className="batch-fields" disabled={busy}>
            <div className="controls-grid">
              <label className="field">
                <span className="field__label">壓縮方式</span>
                <select className="field__input" value={settings.compression} onChange={(event) => {
                  const compression = event.currentTarget.value as BatchSettings['compression'];
                  change({ compression, ...PICTURE_DEFAULTS[compression] });
                }}>
                  {COMPRESSIONS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
                {settings.compression === 'source' && <span className="field__hint">盡量維持原檔的畫質，適合只換格式</span>}
              </label>
              {settings.compression === 'percent' && (
                <label className="field">
                  <span className="field__label">壓到原檔的多少</span>
                  <select className="field__input" value={settings.targetPercent} onChange={(event) => change({ targetPercent: Number(event.currentTarget.value) })}>
                    {COMPRESSION_PERCENT_PRESETS.map(({ label, targetPercent }) => <option key={targetPercent} value={targetPercent}>{label}</option>)}
                  </select>
                </label>
              )}
              {settings.compression === 'size' && (
                <NumberField id="batch-target-mb" label="每部的大小上限（MB）" value={settings.targetMb} min={0.1} max={2000} decimals={1}
                  suggestions={TARGET_MB_PRESETS} hint="已經在上限內、不必轉換編碼的影片，畫質不變" onChange={(targetMb) => change({ targetMb })} />
              )}
              <label className="field">
                <span className="field__label">輸出格式</span>
                <select className="field__input" value={settings.formatId} onChange={(event) => change({ formatId: event.currentTarget.value as VideoOutputFormatId })}>
                  {VIDEO_OUTPUT_FORMATS.map(({ id, label }) => (
                    <option key={id} value={id} disabled={fastFormats !== null && !fastFormats.has(id) && pickVideoFormatMime(id) === null}>{label}</option>
                  ))}
                </select>
                {recordsLive && <span className="field__hint">這個瀏覽器要邊播放邊錄製，處理時間約等於影片總長度，請保持此分頁開啟</span>}
              </label>
            </div>
            <Fold title="更多設定" value={moreSummary}>
              <div className="controls-grid">
                <label className="field">
                  <span className="field__label">解析度上限</span>
                  <select className="field__input" value={settings.maxWidth} onChange={(event) => change({ maxWidth: Number(event.currentTarget.value) })}>
                    {VIDEO_RES_PRESETS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">影格率（fps）</span>
                  <select className="field__input" value={settings.fps} onChange={(event) => change({ fps: Number(event.currentTarget.value) })}>
                    {VIDEO_FPS_PRESETS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">播放速度</span>
                  <select className="field__input" value={settings.speed} onChange={(event) => change({ speed: Number(event.currentTarget.value) })}>
                    {VIDEO_SPEED_PRESETS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
              </div>
              <label className="checkbox-row">
                <input type="checkbox" checked={settings.keepAudio} onChange={(event) => change({ keepAudio: event.currentTarget.checked })} />
                保留聲音
              </label>
            </Fold>
          </fieldset>
        )}
        <p className="field__hint video-tip">要剪片段、裁切、加字幕或配樂，請用 <a href="#video">影片壓縮與轉檔</a>，一次處理一部。</p>
      </section>

      {entries.length > 0 && (
        <section className="panel queue" aria-label="影片清單">
          <ListTools count={`${entries.length} 部影片，共 ${formatDuration(entries.reduce((sum, { info }) => sum + info.durationSec, 0))}`} disabled={busy}
            onSort={entries.length > 1 ? () => { setEntries(sortByName(entries)); setMessage('已依檔名排序'); } : undefined}
            onClear={() => remove(entries, '')} />
          <ul className="task-list">
            {entries.map((entry) => {
              const { id, file, info, result } = entry;
              const problem = problems.get(id)!;
              const active = working?.id === id ? working : null;
              const old = result !== null && !isDone(entry);
              return (
                <li key={id} className="task-card">
                  <div className="task-card__thumb batch-thumb">
                    {info.decodable && <LazyThumbnail name={file.name} load={(isWanted) => thumbnail(entry, isWanted)} />}
                  </div>
                  <div className="task-card__body">
                    <div className="task-card__top">
                      <strong className="task-card__name" title={file.name}>{file.name}</strong>
                      <span className="task-card__dims">
                        {[info.width > 0 && `${info.width} × ${info.height}`, formatDuration(info.durationSec), formatBytes(file.size)].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                    <div className="badges">
                      {active && <span className="badge badge--info">處理中 {active.percent}%</span>}
                      {result && !active && (
                        <span className={`badge ${old ? 'badge--info' : 'badge--ok'}`}>
                          {result.outputWidth ? `${result.outputWidth} × ${result.outputHeight} · ` : ''}{formatBytes(result.byteLength)}
                          {result.outputWidth ? `（${formatSavings(file.size, result.byteLength).label}）` : ''}
                        </span>
                      )}
                      {result?.note && !active && <span className={`badge ${result.overTarget ? 'badge--warn' : 'badge--info'}`}>{result.note}</span>}
                      {old && !active && <span className="badge badge--warn">設定已改，下載的是先前的結果</span>}
                    </div>
                    {problem ? <p className="task-card__error">{problem}</p> : !active && hasFailed(entry) && <p className="task-card__error">{entry.error}</p>}
                  </div>
                  <div className="task-card__actions">
                    {result && (
                      <button type="button" className="btn btn--secondary" aria-label={`下載 ${result.fileName}`} onClick={() => saveFile(asFile(result))}>下載</button>
                    )}
                    <button type="button" className="btn btn--ghost" disabled={busy} aria-label={`移除 ${file.name}`}
                      onClick={() => remove([entry], `已移除 ${file.name}`)}>移除</button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {entries.length > 0 || reading ? (
        <ActionBar error={error || (tooLargeToZip && !busy ? '全部加起來超過 4 GB，放不進一個 ZIP，請逐部下載' : '')}
          progress={working && Math.round(working.overall * 100)} status={status}>
          {waiting.length > 0 && !processing && (
            <button type="button" className="btn btn--primary" disabled={busy || fastFormats === null || (applied.kind === 'audio' && applied.audioFormatId === 'wav' && !wasmReady)}
              onClick={() => void start()}>
              {failed.length === waiting.length ? '重試' : finished.length > outdated.length ? '繼續處理' : '開始處理'}（{waiting.length} 部）
            </button>
          )}
          {(processing || reading) && <button type="button" className="btn btn--secondary" onClick={cancel}>取消</button>}
          {!busy && finished.length > 0 && (
            <ContinueButton onUse={(deliver) => {
              const names = uniqueNames(ready.map(({ result }) => result!.fileName));
              deliver(...ready.map(({ result }, index) => asFile(result!, names[index])));
            }} />
          )}
          {!processing && finished.length > 0 && (
            <button type="button" className={`btn ${waiting.length > 0 ? 'btn--secondary' : 'btn--primary'}`} disabled={busy || tooLargeToZip} onClick={() => void downloadAll()}>
              {zipping ? '打包中…' : ready.length === 1 ? '下載' : `下載 ${ready.length} 部（ZIP）`}
            </button>
          )}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error merge-errors">{error}</p>}
    </>
  );
}
