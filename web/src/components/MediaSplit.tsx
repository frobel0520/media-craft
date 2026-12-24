import { useEffect, useRef, useState } from 'react';
import { AUDIO_INPUT_ACCEPT } from '../lib/audio-format';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { keepAwake } from '../lib/keep-awake';
import type { SplitSource } from '../lib/media-split';
import { parseChapters, partName, planParts, SPLIT_MAX_PARTS, widestGap, type SplitPart, type SplitRule } from '../lib/media-split-plan';
import { saveFile } from '../lib/save-file';
import { detectFastFormats, getVideoFormatSpec, VIDEO_INPUT_ACCEPT, VIDEO_OUTPUT_FORMATS, type VideoOutputFormatId } from '../lib/video-compress';
import type { VideoInfo } from '../lib/video-problem';
import { MB } from '../lib/video-target';
import { formatTime } from '../lib/waveform';
import { ZIP_MAX_BYTES, zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { DownloadList } from './DownloadList';
import { FilePicker } from './FilePicker';
import { ModeSwitch } from './ModeSwitch';
import { NumberField } from './NumberField';
import { SplitTimeline } from './SplitTimeline';
import { useEntryMode } from './ToolPane';

type Kind = 'video' | 'audio';
type Way = SplitRule['by'];

interface Source extends SplitSource {
  id: number;
  file: File;
  url: string;
  /** 只有影片才有。 */
  info: VideoInfo | null;
}

const WORDS = {
  video: {
    title: '影片分段', what: '影片', accept: VIDEO_INPUT_ACCEPT, formats: 'MP4、MOV、WebM、MKV', seconds: 60, here: '從目前的畫面分開',
    desc: '把一部長影片切成好幾段，方便上傳或傳送。直接切開，不必重新壓縮，畫質不變。檔案不會離開你的裝置。',
    waysDesc: '例如限時動態每段 60 秒',
  },
  audio: {
    title: '音訊分段', what: '音訊', accept: AUDIO_INPUT_ACCEPT, formats: 'MP3、M4A、WAV、FLAC、OGG、AAC', seconds: 600, here: '從目前的位置分開',
    desc: '把長錄音、課程或整張專輯切成好幾段。直接切開，不必重新壓縮，音質不變。檔案不會離開你的裝置。',
    waysDesc: '例如每 10 分鐘一段',
  },
} as const;

/** 做好的檔案先放在記憶體裡，單一檔案太大瀏覽器放不下。 */
const MAX_PART_BYTES = 1.5e9;
const LARGE_BYTES = 2e9;
/** 檔案比預設的一段還短時，改用下一個比較短的長度。 */
const SHORTER_SECONDS = [300, 60, 30, 10, 5];

interface MediaSplitProps {
  kind: Kind;
}

/** 把一部影片或一段音訊切成好幾個檔案。 */
export default function MediaSplit({ kind }: MediaSplitProps) {
  const words = WORDS[kind];
  const ways: ReadonlyArray<{ id: Way; title: string; desc: string }> = [
    { id: 'seconds', title: '固定長度', desc: words.waysDesc },
    { id: 'count', title: '平均分配', desc: '指定要分成幾段' },
    { id: 'bytes', title: '檔案大小', desc: '每段不超過上限，方便寄信或上傳' },
    { id: 'cuts', title: '自己選', desc: '邊播放邊選，或貼上章節時間' },
  ];
  const [source, setSource] = useState<Source | null>(null);
  const [way, setWay] = useState<Way>('seconds');
  const [seconds, setSeconds] = useState<number>(words.seconds);
  const [count, setCount] = useState(2);
  const [sizeMb, setSizeMb] = useState(25);
  const [chapters, setChapters] = useState('');
  const [wantsExact, setWantsExact] = useState(false);
  const [fastFormats, setFastFormats] = useState<ReadonlySet<VideoOutputFormatId>>(new Set());
  /** 瀏覽器放不出來的影片仍然可以直接切開。 */
  const [playable, setPlayable] = useState(true);
  const [files, setFiles] = useState<File[]>([]);
  const [loading, setLoading] = useState(false);
  /** 0–100；沒有在切時是 null。 */
  const [progress, setProgress] = useState<number | null>(null);
  const [zipping, setZipping] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const player = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const nextId = useRef(0);
  const job = useRef<AbortController | null>(null);
  const url = useRef('');
  const processing = progress !== null;
  const busy = loading || processing || zipping;

  useEntryMode(ways, busy, (next) => change(() => setWay(next)));
  useEffect(() => {
    if (kind === 'video') void detectFastFormats().then(setFastFormats);
  }, [kind]);
  useEffect(() => () => {
    job.current?.abort();
    URL.revokeObjectURL(url.current);
  }, []);
  useEffect(() => (processing ? keepAwake() : undefined), [processing]);

  const exactFormat = VIDEO_OUTPUT_FORMATS.find(({ id }) => fastFormats.has(id))?.id;
  const canBeExact = Boolean(source?.info?.decodable && exactFormat);
  /** 能直接切的地方隔得很近時，不必讓使用者選。 */
  const gap = source && kind === 'video' ? widestGap(source.points) : 0;
  const mustBeExact = Boolean(source?.problem);
  const exact = way !== 'bytes' && canBeExact && (mustBeExact || (wantsExact && gap > 0.5));

  let parts: SplitPart[] = [];
  let problem = '';
  if (source) {
    const { points } = source;
    try {
      if (mustBeExact && way === 'bytes') throw new Error(`${source.problem}，不能依檔案大小分段，請改用其他分法`);
      if (mustBeExact && !canBeExact) throw new Error(`${source.problem}，這個瀏覽器又不能重新壓縮，所以不能分段。請換 Chrome 或 Edge 試試`);
      parts = planParts(points, way === 'seconds' ? { by: way, seconds } : way === 'count' ? { by: way, count }
        : way === 'bytes' ? { by: way, bytes: sizeMb * MB } : { by: way, cuts: parseChapters(chapters, points.durationSec) }, exact);
      const bytesOf = ({ startSec, endSec }: SplitPart) => ((endSec - startSec) / points.durationSec) * source.file.size;
      if (parts.some((part) => bytesOf(part) > MAX_PART_BYTES)) problem = `每段最多約 ${formatBytes(MAX_PART_BYTES)}，請切成多一點段`;
    } catch (failure) {
      problem = (failure as Error).message;
    }
  }
  const extension = exact ? getVideoFormatSpec(exactFormat!).extension : source?.container ?? '';

  function reset() {
    setFiles([]);
    setStatus('');
    setError('');
  }
  function change(apply: () => void) {
    apply();
    reset();
  }

  async function open(file: File) {
    const controller = new AbortController();
    job.current = controller;
    setLoading(true);
    setError('');
    try {
      const [{ readSplitSource }, { inspectVideo }] = await Promise.all([import('../lib/media-split'), import('../lib/video-fast')]);
      const [split, info] = await Promise.all([
        readSplitSource(file, kind, controller.signal), kind === 'video' ? inspectVideo(file) : null,
      ]);
      if (controller.signal.aborted) return;
      URL.revokeObjectURL(url.current);
      url.current = URL.createObjectURL(file);
      setSource({ ...split, id: ++nextId.current, file, url: url.current, info });
      setPlayable(info?.decodable ?? true);
      setSeconds((current) => (split.points.durationSec > current ? current : SHORTER_SECONDS.find((each) => each < split.points.durationSec) ?? 1));
      setChapters('');
      setWantsExact(false);
      reset();
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorMessage(failure, '讀不到這個檔案，可能是不支援的格式，或檔案已經損毀'));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  async function split({ file, info, container, startSec }: Source) {
    const controller = new AbortController();
    const { signal } = controller;
    job.current = controller;
    reset();
    setProgress(0);
    const made: File[] = [];
    const shared = {
      file, parts, signal,
      onPart: (part: File) => {
        made.push(part);
        if (!signal.aborted) setFiles([...made]);
      },
      onProgress: (percent: number) => { if (!signal.aborted) setProgress(percent); },
    };
    try {
      if (exact) await import('../lib/media-split-exact').then(({ splitExactly }) => splitExactly({ ...shared, info: info!, startSec, formatId: exactFormat!, fastFormats }));
      else await import('../lib/media-split').then(({ splitMedia }) => splitMedia({ ...shared, kind, container }));
      setStatus(`完成 ${made.length} 段，合計 ${formatBytes(made.reduce((sum, { size }) => sum + size, 0))}`);
    } catch (failure) {
      if (signal.aborted) return;
      setFiles([]);
      setError(errorMessage(failure, `無法切開這${kind === 'video' ? '部影片' : '段音訊'}，檔案可能太大或已經損毀`));
    }
    setProgress(null);
  }

  function cancel() {
    job.current?.abort();
    setLoading(false);
    setProgress(null);
    setFiles([]);
    setStatus('已取消');
  }

  /** 在輸入框照時間順序加上一行。 */
  function addHere() {
    const at = Math.max(0, player.current!.currentTime - source!.startSec);
    const lines = chapters.split('\n').filter((line) => line.trim());
    let position = lines.length;
    try {
      position = parseChapters(chapters, source!.points.durationSec).filter(({ sec }) => sec <= at).length;
    } catch {
      // 有看不懂的行時先放在最後，由使用者修正。
    }
    lines.splice(position, 0, `${formatTime(at)} `);
    change(() => setChapters(`${lines.join('\n')}\n`));
  }

  async function downloadAll() {
    if (files.length === 1) return saveFile(files[0]!);
    setZipping(true);
    setError('');
    try {
      const zip = await zipBlobs(files.map((file) => ({ name: file.name, blob: file })));
      saveFile(new File([zip], `${source!.file.name.replace(/\.[^.]+$/, '')}-split.zip`, { type: zip.type }));
    } catch {
      setError('無法打包 ZIP，請逐段下載');
    } finally {
      setZipping(false);
    }
  }

  const totalBytes = files.reduce((sum, { size }) => sum + size, 0);
  const tooLargeToZip = files.length > 1 && totalBytes > ZIP_MAX_BYTES * 0.999;
  const done = files.length > 0 && !processing;
  const lengths = parts.map(({ startSec, endSec }) => endSec - startSec);
  const [shortest, longest] = [Math.min(...lengths), Math.max(...lengths)].map(formatTime);
  const idle = problem || (parts.length < 2 ? (way === 'cuts' ? '還沒有分開，請先選從哪裡分開' : '這樣只有一段，不用切開')
    : `會切成 ${parts.length} 段，每段 ${shortest === longest ? shortest : `${shortest}–${longest}`}`);
  const minutes = Math.floor(seconds / 60);
  const maxMinutes = source ? Math.floor(source.points.durationSec / 60) : 600;

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">{words.title}</h1>
        <p className="hero__desc">{words.desc}</p>
      </section>
      <FilePicker what={words.what} accept={words.accept} formats={words.formats} limits={`最多切成 ${SPLIT_MAX_PARTS} 段`} disabled={busy}
        current={source ? `${source.file.name}（${formatTime(source.points.durationSec)}，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void open(file!)} />
      {source && (
        <section className="panel media-split" aria-label={words.title} aria-busy={busy}>
          {kind === 'video' ? (
            <div className="video-preview" hidden={!playable}>
              <div className="video-player-wrap">
                <video key={source.id} ref={player} src={source.url} controls playsInline className="video-player" aria-label="影片預覽"
                  onError={() => setPlayable(false)} />
              </div>
            </div>
          ) : (
            <audio key={source.id} ref={player} src={source.url} controls preload="metadata" aria-label="試聽音訊" className="video-result__audio" hidden={!playable}
              onError={() => setPlayable(false)} />
          )}
          {!playable && <p className="alert alert--note">這個瀏覽器不能播放這{kind === 'video' ? '部影片' : '段音訊'}，但仍然可以切開。</p>}
          <SplitTimeline key={`film-${source.id}`} film={source.info?.decodable ? source.file : null} parts={parts}
            durationSec={source.points.durationSec} player={player} offsetSec={source.startSec} />
          <ModeSwitch label="怎麼分" modes={ways} value={way} disabled={busy} onChange={(next) => change(() => setWay(next))} />
          <fieldset className="media-split__fields" disabled={busy}>
            {way === 'seconds' && (
              <div className="media-split__length">
                <NumberField key={`minutes-${source.id}`} id={`${kind}-split-minutes`} label="每段最長（分）" value={minutes} min={0} max={Math.max(maxMinutes, minutes)}
                  onChange={(next) => change(() => setSeconds(Math.max(1, next * 60 + (seconds % 60))))} />
                <NumberField key={`seconds-${source.id}`} id={`${kind}-split-seconds`} label="每段最長（秒）" value={seconds % 60} min={minutes === 0 ? 1 : 0} max={59}
                  onChange={(next) => change(() => setSeconds(minutes * 60 + next))} />
              </div>
            )}
            {way === 'count' && (
              <NumberField id={`${kind}-split-count`} label="要分成幾段" value={count} min={2} max={SPLIT_MAX_PARTS} onChange={(next) => change(() => setCount(next))} />
            )}
            {way === 'bytes' && (
              <NumberField id={`${kind}-split-size`} label="每段的大小上限（MB）" value={sizeMb} min={0.1} max={1500} decimals={1} suggestions={[8, 10, 16, 25, 100]}
                onChange={(next) => change(() => setSizeMb(next))} />
            )}
            {way === 'cuts' && (
              <div className="media-split__cuts">
                <label className="field">
                  <span className="field__label">從哪裡分開</span>
                  <textarea className="field__input" rows={5} value={chapters} spellCheck={false} placeholder={'1:30 第一章\n5:00 第二章'}
                    aria-invalid={Boolean(problem)} onChange={(event) => {
                      const next = event.currentTarget.value;
                      change(() => setChapters(next));
                    }} />
                  <span className="field__hint">{problem || '每行一個時間，後面可以加標題，標題會放進檔名'}</span>
                </label>
                <button type="button" className="btn btn--secondary" disabled={!playable} onClick={addHere}>{words.here}</button>
              </div>
            )}
            {gap > 0.5 && !mustBeExact && way !== 'bytes' && (
              <label className="field media-split__exact">
                <span className="field__label">切點</span>
                <select className="field__input" value={exact ? 'exact' : 'copy'} onChange={(event) => {
                  const next = event.currentTarget.value === 'exact';
                  change(() => setWantsExact(next));
                }}>
                  <option value="copy">畫質不變，切點可能提早</option>
                  <option value="exact" disabled={!canBeExact}>準確，要重新壓縮</option>
                </select>
                <span className="field__hint">{exact ? '每一段都重新壓縮，花的時間比較久' : `會提早到最近可以分開的畫面，最多 ${gap.toFixed(1)} 秒`}</span>
              </label>
            )}
          </fieldset>
          {mustBeExact && canBeExact && way !== 'bytes' && <p className="alert alert--note">{source.problem}，所以每一段都會重新壓縮，花的時間比較久。</p>}
          {source.file.size > LARGE_BYTES && <p className="alert alert--note">這個檔案很大，手機或記憶體較少的電腦可能做不完。</p>}
          {parts.length > 1 && !problem && (
            <DownloadList label="每一段" disabled={busy} files={parts.map((part, index) => {
              const file = files[index];
              return {
                name: file?.name ?? partName(source.file.name, index, parts.length, part.title, extension),
                detail: `${formatTime(part.startSec)}–${formatTime(part.endSec)}${file ? `，${formatBytes(file.size)}` : ''}`,
                ...(file && { onDownload: () => saveFile(file) }),
              };
            })} />
          )}
        </section>
      )}
      {source || loading ? (
        <ActionBar error={error || (tooLargeToZip && !busy ? '全部加起來超過 4 GB，放不進一個 ZIP，請逐段下載' : '')} progress={progress}
          status={loading ? '正在讀取檔案…' : processing ? `處理中 ${progress}%，已完成 ${files.length}／${parts.length} 段` : zipping ? '正在打包 ZIP…' : status && done ? status : [status, idle].filter(Boolean).join('。')}>
          {source && !processing && !loading && !done && (
            <button type="button" className="btn btn--primary" disabled={busy || Boolean(problem) || parts.length < 2} onClick={() => void split(source)}>開始分段</button>
          )}
          {(processing || loading) && <button type="button" className="btn btn--secondary" onClick={cancel}>取消</button>}
          {done && <ContinueButton disabled={busy} onUse={(deliver) => deliver(...files)} />}
          {done && (
            <button type="button" className="btn btn--primary" disabled={busy || tooLargeToZip} onClick={() => void downloadAll()}>
              {`下載 ${files.length} 段（ZIP）`}
            </button>
          )}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
