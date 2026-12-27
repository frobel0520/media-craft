import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import {
  computeOutputDimensions, detectFastFormats, formatDuration, formatTimestamp, VIDEO_INPUT_ACCEPT, type VideoOutputFormatId,
} from '../lib/video-compress';
import { layoutBitrates } from '../lib/video-layout-plan';
import { clipSeconds, MERGE_FORMATS, MERGE_MAX_OUTPUT_BYTES, type ClipTrim, type MergeQuality } from '../lib/video-merge-plan';
import { NOISE_LEVELS, type NoiseLevel } from '../lib/video-noise-plan';
import { codecProblem, type VideoInfo } from '../lib/video-problem';
import type { VideoRunResult } from '../lib/video-runner';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { ModeSwitch } from './ModeSwitch';
import { TrimDialog } from './TrimDialog';
import { VideoNoisePreview } from './VideoNoisePreview';
import { VideoOutputFold } from './VideoOutputFold';

interface Shot {
  id: number;
  file: File;
  info: VideoInfo;
  trim: ClipTrim | null;
}

/** 夜拍或室內影片的顆粒變乾淨。 */
export default function VideoNoise() {
  const [shot, setShot] = useState<Shot | null>(null);
  const [levelId, setLevel] = useState<NoiseLevel>('normal');
  const [maxWidth, setMaxWidth] = useState(0);
  const [quality, setQuality] = useState<MergeQuality>('high');
  const [formatId, setFormatId] = useState<VideoOutputFormatId>('mp4-h264');
  const [formats, setFormats] = useState<ReadonlySet<VideoOutputFormatId> | null>(null);
  const [task, setTask] = useState<'read' | 'build' | null>(null);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<VideoRunResult | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [trimming, setTrimming] = useState(false);
  const run = useRef(0);
  const abort = useRef<(() => void) | null>(null);
  const busy = task !== null;
  const resultUrl = result?.url;

  useEffect(() => {
    void detectFastFormats().then((supported) => {
      setFormats(supported);
      const usable = MERGE_FORMATS.find(({ id }) => supported.has(id));
      if (usable) setFormatId((current) => (supported.has(current) ? current : usable.id));
    });
  }, []);
  useEffect(() => () => {
    run.current++;
    abort.current?.();
  }, []);
  useEffect(() => () => {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
  }, [resultUrl]);

  function outdate(note = '') {
    setResult(null);
    setError('');
    setMessage(note);
  }
  /** 改了會影響結果的設定。 */
  function pick<T>(set: (value: T) => void) {
    return (value: T) => {
      set(value);
      outdate();
    };
  }
  /** 做一件可以取消的事；`isCurrent` 是 false 時結果已經用不到了。 */
  async function work(name: NonNullable<typeof task>, fallback: string, action: (isCurrent: () => boolean) => Promise<void>) {
    const current = ++run.current;
    const isCurrent = () => run.current === current;
    outdate();
    setTask(name);
    setProgress(0);
    try {
      await action(isCurrent);
    } catch (failure) {
      if (isCurrent()) setError(errorMessage(failure, fallback));
    } finally {
      if (isCurrent()) {
        abort.current = null;
        setTask(null);
      }
    }
  }

  const open = (file: File) => work('read', '讀不到這個檔案', async (isCurrent) => {
    const info = await import('../lib/video-fast').then(({ inspectVideo }) => inspectVideo(file)).catch(() => null);
    if (!isCurrent()) return;
    if (!info) throw new Error(`${file.name}：這個瀏覽器讀不到這部影片，可能是不支援的格式（例如 AVI），或檔案已經損毀。`);
    if (info.codec === undefined) throw new Error(`${file.name}：這個檔案沒有影像。`);
    if (!info.decodable) throw new Error(`${file.name}：${codecProblem(info.codec, '不能去除雜訊')}`);
    setShot({ id: run.current, file, info, trim: null });
  });

  const { strength } = NOISE_LEVELS.find(({ id }) => id === levelId)!;
  const size = shot && computeOutputDimensions(shot.info.width, shot.info.height, maxWidth, 0);
  const seconds = shot ? clipSeconds(shot) : 0;
  const unsupported = formats !== null && !MERGE_FORMATS.some(({ id }) => formats.has(id));
  const rates = shot && size && layoutBitrates(size, 30, [{ bytes: shot.file.size, durationSec: shot.info.durationSec }], quality);
  const estimated = rates ? ((rates.videoBitsPerSecond + rates.audioBitsPerSecond) * seconds) / 8 : 0;
  const tooLarge = estimated > MERGE_MAX_OUTPUT_BYTES;

  const build = () => work('build', '無法產生影片，請重試，或改選較小的尺寸或其他格式', async (isCurrent) => {
    if (!shot || !size) return;
    const { cleanVideo } = await import('../lib/video-noise');
    if (!isCurrent()) return;
    const made = await cleanVideo({
      file: shot.file, trim: shot.trim, strength, size, formatId, quality,
      onProgress: (percent) => { if (isCurrent()) setProgress(percent); },
      registerAbort: (stop) => { abort.current = stop; },
    });
    if (isCurrent()) setResult(made);
    else if (made) URL.revokeObjectURL(made.url);
  });

  function cancel() {
    run.current++;
    abort.current?.();
    abort.current = null;
    setTask(null);
    setMessage('已取消');
  }

  return (
    <>
      <Hero tool="video-noise">清掉夜拍、室內影片的顆粒和色斑，靜止的地方會變乾淨，移動的東西不會糊成一片。聲音不變。</Hero>
      {unsupported && <p role="alert" className="alert alert--error">這個瀏覽器無法製作影片，請更新瀏覽器，或改用電腦版的 Chrome 或 Edge。</p>}
      <FilePicker what="影片" accept={VIDEO_INPUT_ACCEPT} formats="MP4、MOV、WebM、MKV、MTS 等瀏覽器能播放的影片" limits="畫面越大、影片越長，要處理越久"
        disabled={busy || unsupported} current={shot ? `${shot.file.name}（${formatDuration(shot.info.durationSec)}）` : undefined} onFiles={([file]) => void open(file!)} />
      <section className="panel slideshow" aria-label="去雜訊設定" aria-busy={busy} hidden={!shot}>
        {shot && size && <>
          {result ? (
            <figure className="merge-result">
              <video controls playsInline preload="metadata" src={result.url} aria-label="完成的影片" />
              <figcaption className="muted">{result.outputWidth} × {result.outputHeight} · {formatDuration(seconds)} · {formatBytes(result.byteLength)}</figcaption>
            </figure>
          ) : (
            <VideoNoisePreview key={shot.id} file={shot.file} range={shot.trim ?? { startSec: 0, endSec: shot.info.durationSec }} size={size} strength={strength} disabled={busy} />
          )}
          <ModeSwitch label="要清多乾淨" modes={NOISE_LEVELS} value={levelId} disabled={busy} onChange={pick(setLevel)} />
          <Fold title="只處理其中一段" value={shot.trim ? `${formatTimestamp(shot.trim.startSec)} – ${formatTimestamp(shot.trim.endSec)}` : '整部'}>
            <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => setTrimming(true)}>剪頭尾</button>
          </Fold>
          <VideoOutputFold sourceWidth={shot.info.width} size={size} maxWidth={maxWidth} quality={quality} formatId={formatId} formats={formats} estimatedBytes={estimated}
            disabled={busy} onMaxWidth={pick(setMaxWidth)} onQuality={pick(setQuality)} onFormat={pick(setFormatId)} />
        </>}
      </section>
      {shot || busy ? (
        <ActionBar error={error || (tooLarge ? `預估 ${formatBytes(estimated)}，超過 ${formatBytes(MERGE_MAX_OUTPUT_BYTES)} 的上限。請降低畫質、選較小的尺寸，或剪短影片。` : '')}
          progress={task === 'build' ? progress : null}
          status={task === 'read' ? '正在讀取影片…' : task === 'build' ? `處理中 ${progress}%`
            : result ? `完成，${formatBytes(result.byteLength)}` : message || `輸出 ${formatDuration(seconds)}，約 ${formatBytes(estimated)}`}>
          {shot && (
            <button type="button" className={`btn ${result ? 'btn--secondary' : 'btn--primary'}`} disabled={busy || formats === null || unsupported || tooLarge}
              onClick={() => void build()}>產生影片</button>
          )}
          {busy && <button type="button" className="btn btn--secondary" onClick={cancel}>取消</button>}
          {result && <ContinueButton onUse={(deliver) => deliver(new File([result.blob], result.fileName, { type: result.blob.type }))} />}
          {result && <a className="btn btn--primary" href={result.url} download={result.fileName}>下載 {result.mimeType === 'video/mp4' ? 'MP4' : 'WebM'}</a>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error merge-errors">{error}</p>}
      {trimming && shot && (
        <TrimDialog file={shot.file} durationSec={shot.info.durationSec} trim={shot.trim} onClose={() => setTrimming(false)}
          onApply={(range) => {
            setTrimming(false);
            setShot({ ...shot, trim: range });
            outdate();
          }} />
      )}
    </>
  );
}
