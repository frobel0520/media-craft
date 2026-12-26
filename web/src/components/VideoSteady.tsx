import { useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { framesWithin, moveAt, planSteady, STEADY_LEVELS, type ShakeFrame, type SteadyLevel } from '../lib/shake-path';
import { STILL } from '../lib/shake-motion';
import { drawSteady } from '../lib/steady-draw';
import {
  computeOutputDimensions, detectFastFormats, formatDuration, formatTimestamp, VIDEO_INPUT_ACCEPT, VIDEO_RES_PRESETS, type VideoOutputFormatId,
} from '../lib/video-compress';
import { layoutBitrates } from '../lib/video-layout-plan';
import { clipSeconds, MERGE_FORMATS, MERGE_MAX_OUTPUT_BYTES, MERGE_QUALITIES, type ClipTrim, type MergeQuality } from '../lib/video-merge-plan';
import { codecProblem, type VideoInfo } from '../lib/video-problem';
import type { VideoRunResult } from '../lib/video-runner';
import { ActionBar } from './ActionBar';
import { ClipPlayer } from './ClipPlayer';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { ModeSwitch } from './ModeSwitch';
import { TrimDialog } from './TrimDialog';

interface Shot {
  id: number;
  file: File;
  info: VideoInfo;
  trim: ClipTrim | null;
  /** 鏡頭怎麼動；還沒看完時是 null。 */
  frames: readonly ShakeFrame[] | null;
}

/** 裁掉不到這麼多，就是本來就很平穩。 */
const CALM = 0.01;
/** 看不出怎麼動的畫面超過這個比例時要說明。 */
const UNCLEAR = 0.2;
const percentOf = (part: number) => `${Math.max(1, Math.round(part * 100))}%`;

/** 手持拍攝的影片變平穩。 */
export default function VideoSteady() {
  const [shot, setShot] = useState<Shot | null>(null);
  const [levelId, setLevel] = useState<SteadyLevel>('normal');
  const [isOriginal, setOriginal] = useState(false);
  const [maxWidth, setMaxWidth] = useState(0);
  const [quality, setQuality] = useState<MergeQuality>('high');
  const [formatId, setFormatId] = useState<VideoOutputFormatId>('mp4-h264');
  const [formats, setFormats] = useState<ReadonlySet<VideoOutputFormatId> | null>(null);
  const [task, setTask] = useState<'read' | 'watch' | 'build' | null>(null);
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

  const watch = ({ id, file, info }: Shot) => work('watch', '看不完這部影片，請重試，或先轉檔', async (isCurrent) => {
    const { readShake } = await import('../lib/shake-video');
    const controller = new AbortController();
    abort.current = () => controller.abort();
    const frames = await readShake(file, info.durationSec, controller.signal, (percent) => { if (isCurrent()) setProgress(percent); });
    if (isCurrent() && frames) setShot((latest) => (latest?.id === id ? { ...latest, frames } : latest));
  });

  const open = (file: File) => work('read', '讀不到這個檔案', async (isCurrent) => {
    const info = await import('../lib/video-fast').then(({ inspectVideo }) => inspectVideo(file)).catch(() => null);
    if (!isCurrent()) return;
    if (!info) throw new Error(`${file.name}：這個瀏覽器讀不到這部影片，可能是不支援的格式（例如 AVI），或檔案已經損毀。`);
    if (info.codec === undefined) throw new Error(`${file.name}：這個檔案沒有影像。`);
    if (!info.decodable) throw new Error(`${file.name}：${codecProblem(info.codec, '不能去除晃動')}`);
    const next: Shot = { id: run.current, file, info, trim: null, frames: null };
    setShot(next);
    setOriginal(false);
    void watch(next);
  });

  const level = STEADY_LEVELS.find(({ id }) => id === levelId)!;
  const [frames, trim] = [shot?.frames, shot?.trim];
  const tall = shot ? shot.info.height / shot.info.width : 1;
  const used = useMemo(() => frames && (trim ? framesWithin(frames, trim.startSec, trim.endSec) : frames), [frames, trim]);
  const plan = useMemo(() => used && planSteady(used, tall, level), [used, tall, level]);
  const isUnclear = !!used && used.filter(({ seen }) => !seen).length > used.length * UNCLEAR;
  const size = shot && computeOutputDimensions(shot.info.width, shot.info.height, maxWidth, 0);
  const seconds = shot ? clipSeconds(shot) : 0;
  const unsupported = formats !== null && !MERGE_FORMATS.some(({ id }) => formats.has(id));
  const rates = shot && size && layoutBitrates(size, 30, [{ bytes: shot.file.size, durationSec: shot.info.durationSec }], quality);
  const estimated = rates ? ((rates.videoBitsPerSecond + rates.audioBitsPerSecond) * seconds) / 8 : 0;
  const tooLarge = estimated > MERGE_MAX_OUTPUT_BYTES;

  const build = () => work('build', '無法產生影片，請重試，或改選較小的尺寸或其他格式', async (isCurrent) => {
    if (!shot || !plan || !size) return;
    const { steadyVideo } = await import('../lib/shake-video');
    if (!isCurrent()) return;
    const made = await steadyVideo({
      file: shot.file, trim: shot.trim, plan, size, formatId, quality,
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
      <Hero tool="video-steady">手持拍攝的影片會晃，這裡讓畫面變平穩。四周會裁掉一點，聲音不變。</Hero>
      {unsupported && <p role="alert" className="alert alert--error">這個瀏覽器無法製作影片，請更新瀏覽器，或改用電腦版的 Chrome 或 Edge。</p>}
      <FilePicker what="影片" accept={VIDEO_INPUT_ACCEPT} formats="MP4、MOV、WebM、MKV、MTS 等瀏覽器能播放的影片" limits="越長的影片要分析越久"
        disabled={busy || unsupported} current={shot ? `${shot.file.name}（${formatDuration(shot.info.durationSec)}）` : undefined} onFiles={([file]) => void open(file!)} />
      <section className="panel slideshow" aria-label="防手震設定" aria-busy={busy} hidden={!shot}>
        {shot && size && <>
          {result ? (
            <figure className="merge-result">
              <video controls playsInline preload="metadata" src={result.url} aria-label="完成的影片" />
              <figcaption className="muted">{result.outputWidth} × {result.outputHeight} · {formatDuration(seconds)} · {formatBytes(result.byteLength)}</figcaption>
            </figure>
          ) : (
            <ClipPlayer clips={[{ id: shot.id, file: shot.file, startSec: shot.trim?.startSec ?? 0, seconds, volume: 1 }]} size={size} seconds={seconds} disabled={busy} byFrame
              paint={(context, [frame], _, view) => {
                if (frame) drawSteady(context, view, frame, (!isOriginal && plan && moveAt(plan, frame.seconds!)) || STILL);
              }} />
          )}
          {plan && !result && (
            <div className="music-file">
              <button type="button" className={`btn btn--secondary btn--compact ${isOriginal ? 'btn--active' : ''}`} aria-pressed={isOriginal} disabled={busy}
                onClick={() => setOriginal(!isOriginal)}>看原本的畫面</button>
              <p className="field__hint">{plan.crop < CALM ? '這部影片本來就很平穩，處理前後差不多。' : `寬和高各裁掉 ${percentOf(plan.crop)}，再放大回原本的大小。`}</p>
            </div>
          )}
          {isUnclear && !result && (
            <p role="status" className="alert alert--note">有些畫面太暗、太模糊，或幾乎沒有花紋，看不出怎麼晃，那些地方可能還是會晃。</p>
          )}
          <ModeSwitch label="要多平穩" modes={STEADY_LEVELS} value={levelId} disabled={busy} onChange={pick(setLevel)} />
          <Fold title="只處理其中一段" value={shot.trim ? `${formatTimestamp(shot.trim.startSec)} – ${formatTimestamp(shot.trim.endSec)}` : '整部'}>
            <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => setTrimming(true)}>剪頭尾</button>
          </Fold>
          <Fold title="輸出格式與畫質" value={`${MERGE_FORMATS.find(({ id }) => id === formatId)?.shortLabel} · ${MERGE_QUALITIES.find(({ id }) => id === quality)!.label.replace(/（.*/, '')} · ${size.width} × ${size.height}`}>
            <fieldset className="field-grid" disabled={busy}>
              <label className="field">
                <span className="field__label">影片尺寸</span>
                <select className="field__input" value={maxWidth} onChange={(event) => pick(setMaxWidth)(Number(event.currentTarget.value))}>
                  {VIDEO_RES_PRESETS.map(({ value, label }) => <option key={value} value={value} disabled={value >= shot.info.width}>{label}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">畫質</span>
                <select className="field__input" value={quality} onChange={(event) => pick(setQuality)(event.currentTarget.value as MergeQuality)}>
                  {MERGE_QUALITIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
                <span className="field__hint">預估約 {formatBytes(estimated)}</span>
              </label>
              <label className="field">
                <span className="field__label">輸出格式</span>
                <select className="field__input" value={formatId} onChange={(event) => pick(setFormatId)(event.currentTarget.value as VideoOutputFormatId)}>
                  {MERGE_FORMATS.map(({ id, label }) => <option key={id} value={id} disabled={formats !== null && !formats.has(id)}>{label}</option>)}
                </select>
              </label>
            </fieldset>
          </Fold>
        </>}
      </section>
      {shot || busy ? (
        <ActionBar error={error || (tooLarge ? `預估 ${formatBytes(estimated)}，超過 ${formatBytes(MERGE_MAX_OUTPUT_BYTES)} 的上限。請降低畫質、選較小的尺寸，或剪短影片。` : '')}
          progress={task === 'watch' || task === 'build' ? progress : null}
          status={task === 'read' ? '正在讀取影片…' : task === 'watch' ? `正在看畫面怎麼晃 ${progress}%` : task === 'build' ? `處理中 ${progress}%`
            : result ? `完成，${formatBytes(result.byteLength)}` : message || (plan ? `輸出 ${formatDuration(seconds)}，約 ${formatBytes(estimated)}` : '還沒看完畫面怎麼晃')}>
          {shot && !frames && !busy && <button type="button" className="btn btn--primary" onClick={() => void watch(shot)}>重新分析</button>}
          {plan && (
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
