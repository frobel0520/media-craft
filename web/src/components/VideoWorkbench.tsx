import { useEffect, useMemo, useRef, useState } from 'react';
import { formatBytes, formatSavings } from '../lib/format';
import {
  BITRATE_PRESETS,
  COMPRESSION_PERCENT_PRESETS,
  MAX_GIF_FRAMES,
  MAX_TARGET_PERCENT,
  MIN_TARGET_PERCENT,
  VIDEO_FPS_PRESETS,
  VIDEO_INPUT_ACCEPT,
  VIDEO_OUTPUT_FORMATS,
  VIDEO_RES_PRESETS,
  VIDEO_SPEED_PRESETS,
  type CompressionMode,
  type VideoOutputFormatId,
  type VideoRotation,
  computeCompressionPlan,
  computeSourcePlan,
  detectFastFormats,
  formatDuration,
  formatTimestamp,
  getDefaultSupportedFormat,
  getVideoFormatSpec,
  normalizeTrimRange,
  pickVideoFormatMime,
} from '../lib/video-compress';
import {
  type VideoRunResult,
  runExtractWav,
  runSnapshot,
  runVideoToGif,
  transcodeVideo,
} from '../lib/video-runner';
import { describeVideoProblem, type VideoProblem } from '../lib/video-problem';
import type { OutputFormat } from '../types';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { useEntryMode } from './ToolPane';

type VideoMode = 'transcode' | 'edit' | 'to-gif' | 'extract-wav' | 'snapshot';

const MODES: ReadonlyArray<{ id: VideoMode; title: string; desc: string }> = [
  { id: 'transcode', title: '壓縮與轉檔', desc: '縮小檔案、轉換格式' },
  { id: 'edit', title: '剪輯與變速', desc: '剪片段、變速、旋轉，維持原畫質' },
  { id: 'to-gif', title: '影片轉 GIF', desc: '把一段影片做成動圖' },
  { id: 'extract-wav', title: '取出音訊', desc: '把影片的聲音存成無損 WAV' },
  { id: 'snapshot', title: '擷取畫面', desc: '把目前畫面存成 WebP、PNG 或 JPEG' },
];

interface EncodeSettings {
  compressionMode: CompressionMode;
  targetPercent: number;
  bitrate: number;
  maxWidth: number;
  /** 0 是維持原影格率。 */
  fps: number;
}

/** 壓縮要變小，剪輯要維持原樣，所以各有自己的預設值，也各自記住使用者改過的設定。 */
const ENCODE_DEFAULTS: Record<'transcode' | 'edit', EncodeSettings> = {
  transcode: { compressionMode: 'percent', targetPercent: 60, bitrate: 3_000_000, maxWidth: 1280, fps: 30 },
  edit: { compressionMode: 'source', targetPercent: 60, bitrate: 3_000_000, maxWidth: 0, fps: 0 },
};

const COMPRESSION_MODES: ReadonlyArray<{ id: CompressionMode; label: string }> = [
  { id: 'source', label: '原畫質' },
  { id: 'percent', label: '依原檔比例' },
  { id: 'bitrate', label: '指定位元率' },
];

type SnapshotFormat = 'image/webp' | 'image/png' | 'image/jpeg';

interface VideoWorkbenchProps {
  wasmReady: boolean;
  encodeWav: (pcmBuffer: ArrayBuffer, sampleRate: number, channels: number) => Promise<ArrayBuffer>;
  /** 這個瀏覽器無法輸出的圖片格式。 */
  unsupported?: readonly OutputFormat[];
}

const GIF_WIDTH_PRESETS = [
  { label: '寬 ≤ 320 px（輕量動圖）', value: 320 },
  { label: '寬 ≤ 480 px（標準）', value: 480 },
  { label: '寬 ≤ 640 px（清晰）', value: 640 },
] as const;

const GIF_FPS_PRESETS = [
  { label: '5 fps（極省體積）', value: 5 },
  { label: '8 fps（平衡）', value: 8 },
  { label: '10 fps（流暢）', value: 10 },
  { label: '12 fps（高流暢）', value: 12 },
] as const;

const NONE: readonly OutputFormat[] = [];

export function VideoWorkbench({ wasmReady, encodeWav, unsupported = NONE }: VideoWorkbenchProps) {
  const formatSupport = useMemo(() => {
    const map = new Map<VideoOutputFormatId, boolean>();
    for (const spec of VIDEO_OUTPUT_FORMATS) {
      map.set(spec.id, pickVideoFormatMime(spec.id) !== null);
    }
    return map;
  }, []);

  const [fastFormats, setFastFormats] = useState<ReadonlySet<VideoOutputFormatId>>(new Set());
  useEffect(() => {
    let active = true;
    void detectFastFormats().then((formats) => {
      if (active) setFastFormats(formats);
    });
    return () => {
      active = false;
    };
  }, []);

  const [mode, setMode] = useState<VideoMode>('transcode');
  const [formatId, setFormatId] = useState<VideoOutputFormatId>(() => getDefaultSupportedFormat());
  const [encode, setEncode] = useState(ENCODE_DEFAULTS);
  const purpose = mode === 'edit' ? 'edit' : 'transcode';
  const { compressionMode, targetPercent, bitrate, maxWidth, fps } = encode[purpose];
  const setEncodeSettings = (patch: Partial<EncodeSettings>) =>
    setEncode((previous) => ({ ...previous, [purpose]: { ...previous[purpose], ...patch } }));
  /** 原畫質要連解析度與影格率一起保留；改選其他方式時，再換回這個模式的預設值。 */
  const chooseCompression = (next: CompressionMode) => {
    const defaults = ENCODE_DEFAULTS[purpose];
    const leavingSource = compressionMode === 'source' && maxWidth === 0 && fps === 0;
    setEncodeSettings({
      compressionMode: next,
      ...(next === 'source' && { maxWidth: 0, fps: 0 }),
      ...(next !== 'source' && leavingSource && { maxWidth: defaults.maxWidth, fps: defaults.fps }),
    });
  };
  const [speed, setSpeed] = useState<number>(1);
  const [keepAudio, setKeepAudio] = useState<boolean>(true);

  const [gifMaxWidth, setGifMaxWidth] = useState<number>(480);
  const [gifFps, setGifFps] = useState<number>(8);
  const [snapshotChoice, setSnapshotFormat] = useState<SnapshotFormat>('image/webp');
  const snapshotFormat = unsupported.includes(snapshotChoice) ? 'image/jpeg' : snapshotChoice;

  const [trimStart, setTrimStart] = useState<number>(0);
  const [trimEnd, setTrimEnd] = useState<number>(0);
  const [rotation, setRotation] = useState<VideoRotation>(0);
  const [flipH, setFlipH] = useState<boolean>(false);
  const [flipV, setFlipV] = useState<boolean>(false);

  const [file, setFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ width: number; height: number; duration: number } | null>(null);

  /** 播放器顯示不出畫面的原因，以及還能做什麼。 */
  const [problem, setProblem] = useState<VideoProblem | null>(null);
  const fileRef = useRef<File | null>(null);

  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<VideoRunResult | null>(null);

  function openMode(next: VideoMode) {
    setMode(next);
    setError(null);
  }

  useEntryMode(MODES, busy, openMode);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const abortRef = useRef<(() => void) | null>(null);
  const runRef = useRef(0);

  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  useEffect(() => {
    return () => {
      if (result?.url) URL.revokeObjectURL(result.url);
    };
  }, [result]);

  const handleSelectFile = (selected: File) => {
    abortRef.current?.();
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);
    setError(null);
    setMeta(null);
    setProblem(null);
    setProgress(0);
    setTrimStart(0);
    setTrimEnd(0);
    setRotation(0);
    setFlipH(false);
    setFlipV(false);
    fileRef.current = selected;
    setFile(selected);
    setVideoUrl(URL.createObjectURL(selected));
  };

  const applyMeta = (width: number, height: number, duration: number) => {
    setMeta({ width, height, duration });
    setTrimStart(0);
    setTrimEnd(Number(duration.toFixed(2)));
  };

  const inspect = (selected: File) =>
    import('../lib/video-fast').then(({ inspectVideo }) => inspectVideo(selected)).catch(() => null);

  /** 錄影檔常沒有寫入長度，播放器只回報無限長：改從檔案內容算出來。 */
  const applyPlayerMeta = async (selected: File, { videoWidth, videoHeight, duration }: HTMLVideoElement) => {
    const seconds = Number.isFinite(duration) ? duration : ((await inspect(selected))?.durationSec ?? 0);
    if (fileRef.current === selected) applyMeta(videoWidth, videoHeight, seconds);
  };

  /** 播放器沒有畫面：讀檔案找出原因，順便補上播放器給不了的長度與尺寸。 */
  const explainNoPicture = async (selected: File) => {
    const info = await inspect(selected);
    if (fileRef.current !== selected) return;
    if (info) applyMeta(info.width, info.height, info.durationSec);
    setProblem(describeVideoProblem(info));
  };

  const baseName = file ? file.name.replace(/\.[^/.]+$/, '') : 'video';
  const currentSpec = getVideoFormatSpec(formatId);

  const trimRange = useMemo(
    () => normalizeTrimRange(trimStart, trimEnd, meta?.duration ?? 0),
    [trimStart, trimEnd, meta?.duration],
  );

  const planInput = {
    fileSizeBytes: file?.size ?? 0,
    durationSec: meta?.duration ?? 0,
    trimStartSec: trimRange.startSec,
    trimEndSec: trimRange.endSec,
    speed,
    keepAudio,
  };
  const compressionPlan = computeCompressionPlan({ ...planInput, targetPercent });
  const sourcePlan = computeSourcePlan({ ...planInput, fps, width: meta?.width ?? 0, height: meta?.height ?? 0 });

  const estimatedGifFrames = useMemo(() => {
    if (!meta || trimRange.clipDurationSec <= 0) return 0;
    const outputSec = Math.max(0.2, trimRange.clipDurationSec / speed);
    return Math.min(MAX_GIF_FRAMES, Math.max(1, Math.round(outputSec * gifFps)));
  }, [meta, trimRange.clipDurationSec, speed, gifFps]);

  /** 這個模式要用到畫面，但瀏覽器解不開。 */
  const noPicture = problem !== null && mode !== 'extract-wav' && !(problem.canTranscode && (mode === 'transcode' || mode === 'edit'));

  const hasTransform = rotation !== 0 || flipH || flipV;
  const previewTransform = useMemo(() => {
    const parts: string[] = [];
    if (rotation !== 0) parts.push(`rotate(${rotation}deg)`);
    if (flipH || flipV) parts.push(`scale(${flipH ? -1 : 1}, ${flipV ? -1 : 1})`);
    return parts.length > 0 ? parts.join(' ') : undefined;
  }, [rotation, flipH, flipV]);

  const clearPreviousResult = () => {
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);
    setError(null);
    setProgress(0);
  };

  /** 執行一項處理。按下中止或換影片後，舊的那次就不能再更新畫面。 */
  const run = async (
    work: (job: { onProgress: (percent: number) => void; registerAbort: (abortFn: () => void) => void }) => Promise<VideoRunResult | null>,
    failure: string,
  ) => {
    const id = ++runRef.current;
    const isCurrent = () => runRef.current === id;
    setBusy(true);
    clearPreviousResult();
    try {
      const output = await work({
        onProgress: (percent) => {
          if (isCurrent()) setProgress(percent);
        },
        registerAbort: (fn) => {
          abortRef.current = () => {
            runRef.current++;
            abortRef.current = null;
            fn();
            setBusy(false);
            setProgress(0);
          };
        },
      });
      if (isCurrent()) setResult(output);
      else if (output) URL.revokeObjectURL(output.url);
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : failure);
    } finally {
      if (isCurrent()) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  };

  const handleTranscode = () => {
    if (!file || !videoUrl) return;
    const { videoBitsPerSecond, audioBitsPerSecond } = {
      source: sourcePlan,
      percent: compressionPlan,
      bitrate: { videoBitsPerSecond: bitrate, audioBitsPerSecond: keepAudio ? 128_000 : 0 },
    }[compressionMode];
    void run((job) => transcodeVideo({
      file,
      videoUrl,
      baseName,
      formatId,
      maxWidth,
      fps,
      keepQuality: compressionMode === 'source',
      videoBitsPerSecond,
      audioBitsPerSecond,
      keepAudio,
      speed,
      trimStartSec: trimRange.startSec,
      trimEndSec: trimRange.endSec,
      rotation,
      flipH,
      flipV,
      durationSec: meta?.duration ?? 0,
      ...job,
    }, fastFormats), '影片壓縮轉檔失敗');
  };

  const handleToGif = () => {
    if (!file || !videoUrl) return;
    void run((job) => runVideoToGif({
      videoUrl,
      baseName,
      maxWidth: gifMaxWidth,
      fps: gifFps,
      speed,
      trimStartSec: trimRange.startSec,
      trimEndSec: trimRange.endSec,
      rotation,
      flipH,
      flipV,
      durationSec: meta?.duration ?? 0,
      ...job,
    }), '影片轉 GIF 失敗');
  };

  const handleExtractWav = async () => {
    if (!file || !wasmReady) return;
    setBusy(true);
    clearPreviousResult();
    try {
      const output = await runExtractWav({
        file,
        baseName,
        trimStartSec: trimRange.startSec,
        trimEndSec: trimRange.endSec,
        durationSec: meta?.duration ?? 0,
        encodeWav,
        onProgress: setProgress,
      });
      setResult(output);
    } catch (err) {
      setError(
        err instanceof Error
          ? `無法取出音訊：${err.message}`
          : '無法從此影片解碼音訊軌（可能無音軌或瀏覽器不支援該音訊編碼）',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSnapshot = () => {
    const videoEl = videoRef.current;
    if (!videoEl || !file) return;
    void run(() => runSnapshot({
      videoEl,
      baseName,
      format: snapshotFormat,
      rotation,
      flipH,
      flipV,
    }), '擷取畫面失敗');
  };

  const savings = useMemo(() => {
    if (!file || !result) return null;
    return formatSavings(file.size, result.byteLength);
  }, [file, result]);

  // 收合時顯示在標題旁，讓使用者不展開也知道會怎麼處理。
  const speedLabel = speed === 1 ? '原速' : `${speed}x`;
  const maxWidthLabel = VIDEO_RES_PRESETS.find(({ value }) => value === maxWidth)?.label.replace(/^(最大 |維持)|（.*/g, '');
  const fpsLabel = fps ? `${fps} fps` : '原影格率';
  const compressionLabel = { source: '原畫質', percent: `原檔的 ${targetPercent}%`, bitrate: `${bitrate / 1_000_000} Mbps` }[compressionMode];
  // 每個模式只列收在裡面的設定。
  const moreSummary = [mode === 'edit' && compressionLabel, maxWidthLabel, fpsLabel, mode !== 'edit' && speedLabel, !keepAudio && '靜音'].filter(Boolean).join(' · ');
  const trimmed = meta && trimRange.clipDurationSec < meta.duration - 0.05;
  const outputSeconds = speed !== 1 && mode !== 'extract-wav' ? `，${speed}x 後約 ${(trimRange.clipDurationSec / speed).toFixed(1)} 秒` : '';
  const trimSummary = `${trimmed ? `${formatTimestamp(trimRange.startSec)} – ${formatTimestamp(trimRange.endSec)}，共` : '整部'} ${trimRange.clipDurationSec.toFixed(1)} 秒${outputSeconds}`;
  const transformSummary = [rotation && `旋轉 ${rotation}°`, flipH && '水平翻轉', flipV && '垂直翻轉'].filter(Boolean).join(' · ') || '維持原始方向';

  const compressionFields = (
    <div className="video-compress-box">
      <div className="video-compress-box__head">
        <span className="field__label">壓縮方式</span>
        <div className="transform-toolbar" role="radiogroup" aria-label="壓縮方式">
          {COMPRESSION_MODES.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={compressionMode === id}
              className={`btn btn--secondary btn--compact ${compressionMode === id ? 'btn--active' : ''}`}
              onClick={() => chooseCompression(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {compressionMode === 'source' && (
        <p className="muted">
          盡量維持原檔的畫質{file && meta ? `，預估約 ${formatBytes(sourcePlan.estimatedBytes)}，超過 30 fps 的影片會更大` : ''}。只剪掉結尾時通常可以直接複製，畫質完全不變。
        </p>
      )}
      {compressionMode === 'percent' && (
        <div className="video-percent-control">
          <div className="video-percent-control__row">
            <label htmlFor="video-target-percent" className="field__label">
              目標檔案大小：原檔的 <strong>{compressionPlan.targetPercent}%</strong>
              （約減少 {compressionPlan.reductionPercent}%）
            </label>
            <span className="muted">
              {file && meta
                ? `預估約 ${formatBytes(compressionPlan.estimatedBytes)} · ${(compressionPlan.videoBitsPerSecond / 1_000_000).toFixed(2)} Mbps`
                : '選取影片後顯示預估大小'}
            </span>
          </div>
          <input
            id="video-target-percent"
            type="range"
            min={MIN_TARGET_PERCENT}
            max={MAX_TARGET_PERCENT}
            step={5}
            value={targetPercent}
            onChange={(e) => setEncodeSettings({ targetPercent: Number(e.target.value) })}
          />
          <div className="transform-toolbar" aria-label="快速壓縮比例預設">
            {COMPRESSION_PERCENT_PRESETS.map((preset) => (
              <button
                key={preset.targetPercent}
                type="button"
                className={`btn btn--secondary btn--compact ${targetPercent === preset.targetPercent ? 'btn--active' : ''}`}
                onClick={() => setEncodeSettings({ targetPercent: preset.targetPercent })}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {compressionMode === 'bitrate' && (
        <div className="field">
          <label htmlFor="video-bitrate" className="field__label">
            畫質位元率
          </label>
          <select
            id="video-bitrate"
            className="field__input"
            value={bitrate}
            onChange={(e) => setEncodeSettings({ bitrate: Number(e.target.value) })}
          >
            {BITRATE_PRESETS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
  const formatField = (
    <div className="field">
      <label htmlFor="video-output-format" className="field__label">
        輸出格式
      </label>
      <select
        id="video-output-format"
        className="field__input"
        value={formatId}
        onChange={(e) => setFormatId(e.target.value as VideoOutputFormatId)}
      >
        {VIDEO_OUTPUT_FORMATS.map((spec) => {
          const supported = formatSupport.get(spec.id) || fastFormats.has(spec.id);
          return (
            <option key={spec.id} value={spec.id} disabled={!supported}>
              {spec.label}
              {supported ? '' : ' — 此瀏覽器不支援'}
            </option>
          );
        })}
      </select>
    </div>
  );
  const speedField = (
    <div className="field">
      <label htmlFor="video-speed" className="field__label">
        播放速度
      </label>
      <select
        id="video-speed"
        className="field__input"
        value={speed}
        onChange={(e) => setSpeed(Number(e.target.value))}
      >
        {VIDEO_SPEED_PRESETS.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </select>
      {speed !== 1 && !fastFormats.has(formatId) && (
        <span className="field__hint">這個瀏覽器要邊播放邊錄製，處理時間約等於輸出長度；處理時請保持此分頁開啟。</span>
      )}
    </div>
  );
  const sizeFields = (
    <>
      <div className="field">
        <label htmlFor="video-max-width" className="field__label">
          解析度上限
        </label>
        <select
          id="video-max-width"
          className="field__input"
          value={maxWidth}
          onChange={(e) => setEncodeSettings({ maxWidth: Number(e.target.value) })}
        >
          {VIDEO_RES_PRESETS.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="video-fps" className="field__label">
          影格率（FPS）
        </label>
        <select
          id="video-fps"
          className="field__input"
          value={fps}
          onChange={(e) => setEncodeSettings({ fps: Number(e.target.value) })}
        >
          {VIDEO_FPS_PRESETS.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
      </div>
    </>
  );
  const audioField = (
    <div className="field">
      <label className="checkbox-row">
        <input type="checkbox" checked={keepAudio} onChange={(e) => setKeepAudio(e.target.checked)} />
        <span>保留聲音</span>
      </label>
    </div>
  );

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">影片壓縮與轉檔</h1>
        <p className="hero__desc">
          縮小影片、轉換格式、剪片段、變速與旋轉，也能轉成 GIF、取出音訊或截圖。檔案不會離開你的裝置。
        </p>
      </section>

      <FilePicker what="影片" accept={VIDEO_INPUT_ACCEPT} formats="MP4、MOV、WebM、MKV、OGV、3GP、M4V、AVI"
        limits="實際能開啟的格式依瀏覽器而定" inputId="video-file-picker" disabled={busy} current={file?.name}
        onFiles={([selected]) => handleSelectFile(selected)} />

      <section className="panel controls" aria-label="影片處理設定">
        <div className="mode-switch mode-switch--five" role="radiogroup" aria-label="影片處理模式">
          {MODES.map((item) => (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={mode === item.id}
              className={`mode-card ${mode === item.id ? 'mode-card--active' : ''}`}
              onClick={() => openMode(item.id)}
            >
              <strong>{item.title}</strong>
              <span>{item.desc}</span>
            </button>
          ))}
        </div>

        {mode === 'transcode' && (
          <>
            {compressionFields}
            <div className="controls-grid">{formatField}</div>
            <Fold title="更多設定" value={moreSummary}>
              <div className="controls-grid">
                {sizeFields}
                {speedField}
                {audioField}
              </div>
            </Fold>
          </>
        )}

        {mode === 'edit' && (
          <>
            <div className="controls-grid">
              {speedField}
              {formatField}
            </div>
            {!meta && <p className="field__hint">加入影片後，下面會出現時間裁切與旋轉。</p>}
            <Fold title="更多設定" value={moreSummary}>
              {compressionFields}
              <div className="controls-grid">
                {sizeFields}
                {audioField}
              </div>
            </Fold>
          </>
        )}

        {mode === 'to-gif' && (
          <>
            <div className="controls-grid">
              <div className="field">
                <label htmlFor="gif-max-width" className="field__label">
                  GIF 尺寸上限
                </label>
                <select
                  id="gif-max-width"
                  className="field__input"
                  value={gifMaxWidth}
                  onChange={(e) => setGifMaxWidth(Number(e.target.value))}
                >
                  {GIF_WIDTH_PRESETS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <span className="field__hint">
                  {meta
                    ? `預計擷取 ${estimatedGifFrames} 張影格（上限 ${MAX_GIF_FRAMES} 張）`
                    : `最多 ${MAX_GIF_FRAMES} 張影格，建議裁切 15 秒以內的片段`}
                </span>
              </div>
            </div>
            <Fold title="更多設定" value={`${gifFps} fps · ${speedLabel}`}>
              <div className="controls-grid">
                <div className="field">
                  <label htmlFor="gif-fps" className="field__label">
                    GIF 影格率
                  </label>
                  <select
                    id="gif-fps"
                    className="field__input"
                    value={gifFps}
                    onChange={(e) => setGifFps(Number(e.target.value))}
                  >
                    {GIF_FPS_PRESETS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="gif-speed" className="field__label">
                    動圖速度
                  </label>
                  <select
                    id="gif-speed"
                    className="field__input"
                    value={speed}
                    onChange={(e) => setSpeed(Number(e.target.value))}
                  >
                    {VIDEO_SPEED_PRESETS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </Fold>
          </>
        )}

        {mode === 'snapshot' && (
          <div className="controls-grid">
            <div className="field">
              <label htmlFor="snapshot-format" className="field__label">
                畫面輸出格式
              </label>
              <select
                id="snapshot-format"
                className="field__input"
                value={snapshotFormat}
                onChange={(e) => setSnapshotFormat(e.target.value as SnapshotFormat)}
              >
                <option value="image/webp" disabled={unsupported.includes('image/webp')}>WebP（高畫質小體積）</option>
                <option value="image/png">PNG（無損畫質）</option>
                <option value="image/jpeg">JPEG（通用相容）</option>
              </select>
              {unsupported.includes('image/webp') && <span className="field__hint">這個瀏覽器無法輸出 WebP</span>}
            </div>
          </div>
        )}
      </section>

      {problem && (
        <div className="alert alert--error" role="alert">
          {problem.message}
        </div>
      )}

      {error && (
        <div className="alert alert--error" role="alert">
          {error}
        </div>
      )}

      {file && videoUrl && (
        <section className="panel video-stage" aria-label="影片預覽與執行">
          <div className="video-player-wrap" hidden={problem !== null && mode !== 'extract-wav'}>
            <video
              ref={videoRef}
              src={videoUrl}
              controls
              playsInline
              className="video-player"
              style={previewTransform ? { transform: previewTransform } : undefined}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth === 0) return void explainNoPicture(file);
                void applyPlayerMeta(file, v);
              }}
              onError={() => void explainNoPicture(file)}
            />
          </div>

          {meta && mode !== 'snapshot' && !noPicture && (
            <Fold title="時間裁切" value={trimSummary} open={mode !== 'transcode'}>
              <div className="video-trim-row">
                <div className="video-trim-field">
                  <label htmlFor="video-trim-start" className="field__label">
                    開始秒數
                  </label>
                  <div className="video-trim-input-group">
                    <input
                      id="video-trim-start"
                      type="number"
                      className="field__input"
                      min={0}
                      max={Math.max(0, meta.duration - 0.2)}
                      step={0.1}
                      value={trimStart}
                      onChange={(e) => setTrimStart(Math.max(0, Number(e.target.value) || 0))}
                    />
                    <button
                      type="button"
                      className="btn btn--secondary btn--compact"
                      onClick={() => {
                        const cur = videoRef.current?.currentTime ?? 0;
                        setTrimStart(Number(cur.toFixed(2)));
                      }}
                    >
                      設為目前位置
                    </button>
                  </div>
                </div>

                <div className="video-trim-field">
                  <label htmlFor="video-trim-end" className="field__label">
                    結束秒數
                  </label>
                  <div className="video-trim-input-group">
                    <input
                      id="video-trim-end"
                      type="number"
                      className="field__input"
                      min={0.2}
                      max={meta.duration}
                      step={0.1}
                      value={trimEnd}
                      onChange={(e) => setTrimEnd(Math.min(meta.duration, Number(e.target.value) || meta.duration))}
                    />
                    <button
                      type="button"
                      className="btn btn--secondary btn--compact"
                      onClick={() => {
                        const cur = videoRef.current?.currentTime ?? meta.duration;
                        setTrimEnd(Number(Math.max(0.2, cur).toFixed(2)));
                      }}
                    >
                      設為目前位置
                    </button>
                  </div>
                </div>

                {trimmed && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--compact"
                    onClick={() => {
                      setTrimStart(0);
                      setTrimEnd(Number(meta.duration.toFixed(2)));
                    }}
                  >
                    重設區間
                  </button>
                )}
              </div>
            </Fold>
          )}

          {meta && mode !== 'extract-wav' && !noPicture && (
            <Fold title="旋轉與翻轉" value={transformSummary} open={mode === 'edit'}>
              <div className="transform-toolbar">
                <button
                  type="button"
                  className="btn btn--secondary btn--compact"
                  onClick={() => setRotation((prev) => (((prev + 270) % 360) as VideoRotation))}
                >
                  ↺ 左轉 90°
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--compact"
                  onClick={() => setRotation((prev) => (((prev + 90) % 360) as VideoRotation))}
                >
                  ↻ 右轉 90°
                </button>
                <button
                  type="button"
                  className={`btn btn--secondary btn--compact ${flipH ? 'btn--active' : ''}`}
                  aria-pressed={flipH}
                  onClick={() => setFlipH((prev) => !prev)}
                >
                  ⇄ 水平翻轉
                </button>
                <button
                  type="button"
                  className={`btn btn--secondary btn--compact ${flipV ? 'btn--active' : ''}`}
                  aria-pressed={flipV}
                  onClick={() => setFlipV((prev) => !prev)}
                >
                  ⇅ 垂直翻轉
                </button>
                {hasTransform && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--compact"
                    onClick={() => {
                      setRotation(0);
                      setFlipH(false);
                      setFlipV(false);
                    }}
                  >
                    重設方向
                  </button>
                )}
              </div>
            </Fold>
          )}

          <div className="video-bar">
            <div className="queue__stats" aria-live="polite">
              <strong>{file.name}</strong>
              <span className="muted">
                {formatBytes(file.size)}
                {meta && meta.width > 0 ? ` · ${meta.width}×${meta.height}` : ''}
                {meta ? ` · ${formatDuration(meta.duration)}` : ''}
              </span>
            </div>

            <div className="queue__actions">
              {(mode === 'transcode' || mode === 'edit') && (
                <>
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={busy || noPicture || !meta}
                    onClick={handleTranscode}
                  >
                    {busy
                      ? `處理中 ${progress}%…`
                      : compressionMode === 'percent'
                        ? `開始壓縮至 ${compressionPlan.targetPercent}%（${currentSpec.shortLabel}）`
                        : mode === 'edit' ? `開始輸出（${currentSpec.shortLabel}）` : `開始轉為 ${currentSpec.shortLabel}`}
                  </button>
                  {busy && (
                    <button
                      type="button"
                      className="btn btn--ghost"
                      onClick={() => abortRef.current?.()}
                    >
                      中止
                    </button>
                  )}
                </>
              )}

              {mode === 'to-gif' && (
                <>
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={busy || noPicture || !meta}
                    onClick={handleToGif}
                  >
                    {busy ? `產生 GIF 中 ${progress}%…` : '開始轉為 GIF 動圖'}
                  </button>
                  {busy && (
                    <button
                      type="button"
                      className="btn btn--ghost"
                      onClick={() => abortRef.current?.()}
                    >
                      中止
                    </button>
                  )}
                </>
              )}

              {mode === 'extract-wav' && (
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={busy || !wasmReady}
                  onClick={() => void handleExtractWav()}
                >
                  {busy ? `處理中 ${progress}%…` : '取出音訊（WAV）'}
                </button>
              )}

              {mode === 'snapshot' && (
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={busy || noPicture}
                  onClick={handleSnapshot}
                >
                  擷取目前畫面
                </button>
              )}
            </div>
          </div>

          {busy && (
            <div className="progress-track" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
              <div className="progress-track__fill" style={{ width: `${progress}%` }} />
            </div>
          )}

          {result && (
            <div className="video-result" aria-live="polite">
              <div className="video-result__info">
                <strong>處理完成：{result.fileName}</strong>
                <span className="muted">
                  {file ? `原始 ${formatBytes(file.size)} → ` : ''}
                  輸出 {formatBytes(result.byteLength)}
                  {savings && result.mimeType.startsWith('video/') ? `（${savings.label}）` : ''}
                  {result.outputWidth && result.outputHeight ? ` · ${result.outputWidth}×${result.outputHeight}` : ''}
                </span>
                {mode === 'transcode' && compressionMode !== 'source' && savings && result.mimeType.startsWith('video/') && !savings.reduced && (
                  <span className="muted">
                    提示：輸出檔比原檔大，建議調低目標比例（%）、降低解析度或改選 WebM（VP9/AV1）。
                  </span>
                )}
              </div>

              {result.mimeType.startsWith('video/') && (
                <video src={result.url} controls playsInline className="video-result__video" />
              )}
              {result.mimeType === 'audio/wav' && (
                <audio src={result.url} controls className="video-result__audio" />
              )}
              {result.mimeType.startsWith('image/') && (
                <img
                  src={result.url}
                  alt={result.mimeType === 'image/gif' ? '轉換後的 GIF 動圖' : '擷取的影片畫面'}
                  className="video-result__thumb"
                />
              )}
              <a href={result.url} download={result.fileName} className="btn btn--primary">
                下載檔案
              </a>
            </div>
          )}
        </section>
      )}
    </>
  );
}
