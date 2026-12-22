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

type VideoMode = 'transcode' | 'to-gif' | 'extract-wav' | 'snapshot';
type SnapshotFormat = 'image/webp' | 'image/png' | 'image/jpeg';

interface VideoWorkbenchProps {
  wasmReady: boolean;
  encodeWav: (pcmBuffer: ArrayBuffer, sampleRate: number, channels: number) => Promise<ArrayBuffer>;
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

export function VideoWorkbench({ wasmReady, encodeWav }: VideoWorkbenchProps) {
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
  const [compressionMode, setCompressionMode] = useState<CompressionMode>('percent');
  const [targetPercent, setTargetPercent] = useState<number>(60);
  const [manualBitrate, setManualBitrate] = useState<number>(3_000_000);
  const [maxWidth, setMaxWidth] = useState<number>(1280);
  const [fps, setFps] = useState<number>(30);
  const [speed, setSpeed] = useState<number>(1);
  const [keepAudio, setKeepAudio] = useState<boolean>(true);

  const [gifMaxWidth, setGifMaxWidth] = useState<number>(480);
  const [gifFps, setGifFps] = useState<number>(8);
  const [snapshotFormat, setSnapshotFormat] = useState<SnapshotFormat>('image/webp');

  const [trimStart, setTrimStart] = useState<number>(0);
  const [trimEnd, setTrimEnd] = useState<number>(0);
  const [rotation, setRotation] = useState<VideoRotation>(0);
  const [flipH, setFlipH] = useState<boolean>(false);
  const [flipV, setFlipV] = useState<boolean>(false);

  const [file, setFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ width: number; height: number; duration: number } | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<VideoRunResult | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const abortRef = useRef<(() => void) | null>(null);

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

  const handleSelectFile = (selected: File | null) => {
    if (!selected) return;
    if (abortRef.current) {
      abortRef.current();
      abortRef.current = null;
    }
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);
    setError(null);
    setMeta(null);
    setProgress(0);
    setTrimStart(0);
    setTrimEnd(0);
    setRotation(0);
    setFlipH(false);
    setFlipV(false);
    setFile(selected);
    setVideoUrl(URL.createObjectURL(selected));
  };

  const baseName = file ? file.name.replace(/\.[^/.]+$/, '') : 'video';
  const currentSpec = getVideoFormatSpec(formatId);

  const trimRange = useMemo(
    () => normalizeTrimRange(trimStart, trimEnd, meta?.duration ?? 0),
    [trimStart, trimEnd, meta?.duration],
  );

  const compressionPlan = useMemo(
    () =>
      computeCompressionPlan({
        fileSizeBytes: file?.size ?? 0,
        durationSec: meta?.duration ?? 0,
        trimStartSec: trimRange.startSec,
        trimEndSec: trimRange.endSec,
        speed,
        targetPercent,
        keepAudio,
      }),
    [file?.size, meta?.duration, trimRange.startSec, trimRange.endSec, speed, targetPercent, keepAudio],
  );

  const estimatedGifFrames = useMemo(() => {
    if (!meta || trimRange.clipDurationSec <= 0) return 0;
    const outputSec = Math.max(0.2, trimRange.clipDurationSec / speed);
    return Math.min(MAX_GIF_FRAMES, Math.max(1, Math.round(outputSec * gifFps)));
  }, [meta, trimRange.clipDurationSec, speed, gifFps]);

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

  const handleTranscode = async () => {
    if (!file || !videoUrl) return;
    setBusy(true);
    clearPreviousResult();
    const videoBps =
      compressionMode === 'percent' ? compressionPlan.videoBitsPerSecond : manualBitrate;
    const audioBps =
      compressionMode === 'percent'
        ? compressionPlan.audioBitsPerSecond
        : keepAudio
          ? 128_000
          : 0;

    try {
      const output = await transcodeVideo({
        file,
        videoUrl,
        baseName,
        formatId,
        maxWidth,
        fps,
        videoBitsPerSecond: videoBps,
        audioBitsPerSecond: audioBps,
        keepAudio,
        speed,
        trimStartSec: trimRange.startSec,
        trimEndSec: trimRange.endSec,
        rotation,
        flipH,
        flipV,
        onProgress: setProgress,
        registerAbort: (fn) => {
          abortRef.current = () => {
            fn();
            setBusy(false);
            setProgress(0);
          };
        },
      }, fastFormats);
      if (output) setResult(output);
    } catch (err) {
      setError(err instanceof Error ? err.message : '影片壓縮轉檔失敗');
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  };

  const handleToGif = async () => {
    if (!file || !videoUrl) return;
    setBusy(true);
    clearPreviousResult();
    try {
      const output = await runVideoToGif({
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
        onProgress: setProgress,
        registerAbort: (fn) => {
          abortRef.current = () => {
            fn();
            setBusy(false);
            setProgress(0);
          };
        },
      });
      if (output) setResult(output);
    } catch (err) {
      setError(err instanceof Error ? err.message : '影片轉 GIF 失敗');
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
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
          ? `音訊抽離失敗：${err.message}`
          : '無法從此影片解碼音訊軌（可能無音軌或瀏覽器不支援該音訊編碼）',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSnapshot = async () => {
    const videoEl = videoRef.current;
    if (!videoEl || !file) return;
    setBusy(true);
    clearPreviousResult();
    try {
      const output = await runSnapshot({
        videoEl,
        baseName,
        format: snapshotFormat,
        rotation,
        flipH,
        flipV,
      });
      setResult(output);
    } catch (err) {
      setError(err instanceof Error ? err.message : '擷取封面失敗');
    } finally {
      setBusy(false);
    }
  };

  const savings = useMemo(() => {
    if (!file || !result) return null;
    return formatSavings(file.size, result.byteLength);
  }, [file, result]);

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">影片壓縮、多格式轉檔與剪輯工具</h1>
        <p className="hero__desc">
          100% 瀏覽器本地處理與 Rust WebAssembly 封裝，支援自訂壓縮比例（%）、MP4 / WebM（VP9・VP8・AV1）/ MKV 轉檔、片段裁切、變速、旋轉翻轉、影片轉 GIF 與無損 WAV 音訊抽離，檔案全程不離開您的裝置。
        </p>
      </section>

      <section className="panel controls" aria-label="影片處理設定">
        <div className="mode-switch mode-switch--four" role="radiogroup" aria-label="影片處理模式">
          {(
            [
              { id: 'transcode', title: '影片壓縮／轉檔', desc: '按比例（%）壓縮、多格式轉檔、裁切與變速' },
              { id: 'to-gif', title: '影片轉 GIF', desc: '將影片片段轉為循環動圖（GIF89a）' },
              { id: 'extract-wav', title: '抽離音訊（WAV）', desc: 'Rust WASM 封裝 16-bit 無損 WAV（支援裁切）' },
              { id: 'snapshot', title: '擷取封面圖', desc: '時間軸截圖 WebP / PNG / JPEG（支援旋轉）' },
            ] as Array<{ id: VideoMode; title: string; desc: string }>
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={mode === item.id}
              className={`mode-card ${mode === item.id ? 'mode-card--active' : ''}`}
              onClick={() => {
                setMode(item.id);
                setError(null);
              }}
            >
              <strong>{item.title}</strong>
              <span>{item.desc}</span>
            </button>
          ))}
        </div>

        {mode === 'transcode' && (
          <>
            <div className="video-compress-box">
              <div className="video-compress-box__head">
                <span className="field__label">壓縮控制方式</span>
                <div className="transform-toolbar" role="radiogroup" aria-label="壓縮控制方式">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={compressionMode === 'percent'}
                    className={`btn btn--secondary btn--compact ${compressionMode === 'percent' ? 'btn--active' : ''}`}
                    onClick={() => setCompressionMode('percent')}
                  >
                    按目標比例壓縮（%）
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={compressionMode === 'bitrate'}
                    className={`btn btn--secondary btn--compact ${compressionMode === 'bitrate' ? 'btn--active' : ''}`}
                    onClick={() => setCompressionMode('bitrate')}
                  >
                    指定位元率（Mbps）
                  </button>
                </div>
              </div>

              {compressionMode === 'percent' ? (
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
                    onChange={(e) => setTargetPercent(Number(e.target.value))}
                  />
                  <div className="transform-toolbar" aria-label="快速壓縮比例預設">
                    {COMPRESSION_PERCENT_PRESETS.map((preset) => (
                      <button
                        key={preset.targetPercent}
                        type="button"
                        className={`btn btn--secondary btn--compact ${targetPercent === preset.targetPercent ? 'btn--active' : ''}`}
                        onClick={() => setTargetPercent(preset.targetPercent)}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="field">
                  <label htmlFor="video-bitrate" className="field__label">
                    畫質位元率
                  </label>
                  <select
                    id="video-bitrate"
                    className="field__input"
                    value={manualBitrate}
                    onChange={(e) => setManualBitrate(Number(e.target.value))}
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

            <div className="controls-grid">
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

              <div className="field">
                <label htmlFor="video-max-width" className="field__label">
                  解析度上限
                </label>
                <select
                  id="video-max-width"
                  className="field__input"
                  value={maxWidth}
                  onChange={(e) => setMaxWidth(Number(e.target.value))}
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
                  onChange={(e) => setFps(Number(e.target.value))}
                >
                  {VIDEO_FPS_PRESETS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>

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
                {mode === 'transcode' && speed !== 1 && (
                  <span className="field__hint">變速要邊播放邊錄製，處理時間約等於輸出長度；處理時請保持此分頁開啟。</span>
                )}
              </div>

              <div className="field">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={keepAudio}
                    onChange={(e) => setKeepAudio(e.target.checked)}
                  />
                  <span>保留原始音訊軌（取消勾選即靜音／移除音訊）</span>
                </label>
              </div>
            </div>
          </>
        )}

        {mode === 'to-gif' && (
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
            </div>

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

            <div className="field">
              <span className="field__label">影格估算</span>
              <p className="muted" style={{ margin: '10px 0 0' }}>
                {meta
                  ? `預計擷取 ${estimatedGifFrames} 張影格（上限 ${MAX_GIF_FRAMES} 張）`
                  : `最多 ${MAX_GIF_FRAMES} 張影格，建議裁切 15 秒以內片段`}
              </p>
            </div>
          </div>
        )}

        {mode === 'snapshot' && (
          <div className="controls-grid">
            <div className="field">
              <label htmlFor="snapshot-format" className="field__label">
                封面輸出格式
              </label>
              <select
                id="snapshot-format"
                className="field__input"
                value={snapshotFormat}
                onChange={(e) => setSnapshotFormat(e.target.value as SnapshotFormat)}
              >
                <option value="image/webp">WebP（高畫質小體積）</option>
                <option value="image/png">PNG（無損畫質）</option>
                <option value="image/jpeg">JPEG（通用相容）</option>
              </select>
            </div>
          </div>
        )}
      </section>

      <section
        className={`dropzone ${dragActive ? 'dropzone--active' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          if (e.dataTransfer.files?.[0]) {
            handleSelectFile(e.dataTransfer.files[0]);
          }
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept={VIDEO_INPUT_ACCEPT}
          className="sr-only"
          id="video-file-picker"
          onChange={(e) => {
            if (e.target.files?.[0]) {
              handleSelectFile(e.target.files[0]);
              e.target.value = '';
            }
          }}
        />
        <p className="dropzone__title">
          {file ? `已選取：${file.name}` : '拖放影片到這裡，或點擊選取檔案'}
        </p>
        <p className="dropzone__hint">
          支援 MP4、MOV、WebM、MKV、OGV、3GP、M4V（依瀏覽器解碼支援）· 100% 本機處理，不會上傳至任何伺服器
        </p>
        <button
          type="button"
          className="btn btn--primary"
          onClick={() => fileInputRef.current?.click()}
        >
          {file ? '更換影片檔案' : '選取影片檔案'}
        </button>
      </section>

      {error && (
        <div className="alert alert--error" role="alert">
          {error}
        </div>
      )}

      {file && videoUrl && (
        <section className="panel video-stage" aria-label="影片預覽與執行">
          <div className="video-player-wrap">
            <video
              ref={videoRef}
              src={videoUrl}
              controls
              playsInline
              className="video-player"
              style={previewTransform ? { transform: previewTransform } : undefined}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                const dur = Number.isFinite(v.duration) ? v.duration : 0;
                setMeta({ width: v.videoWidth, height: v.videoHeight, duration: dur });
                setTrimStart(0);
                setTrimEnd(Number(dur.toFixed(2)));
              }}
            />
          </div>

          {meta && mode !== 'snapshot' && (
            <div className="video-edit-panel" aria-label="影片時間裁切">
              <div className="video-edit-panel__head">
                <strong>時間裁切區間</strong>
                <span className="muted">
                  已選 {formatTimestamp(trimRange.startSec)} – {formatTimestamp(trimRange.endSec)}
                  （共 {trimRange.clipDurationSec.toFixed(1)} 秒
                  {speed !== 1 && mode !== 'extract-wav'
                    ? ` → ${speed}x 輸出約 ${(trimRange.clipDurationSec / speed).toFixed(1)} 秒`
                    : ''}
                  ）
                </span>
              </div>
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
              </div>
            </div>
          )}

          {meta && mode !== 'extract-wav' && (
            <div className="video-edit-panel" aria-label="畫面旋轉與翻轉">
              <div className="video-edit-panel__head">
                <strong>畫面旋轉與翻轉</strong>
                <span className="muted">
                  {hasTransform
                    ? `旋轉 ${rotation}°${flipH ? ' · 水平翻轉' : ''}${flipV ? ' · 垂直翻轉' : ''}`
                    : '維持原始方向'}
                </span>
              </div>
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
            </div>
          )}

          <div className="video-bar">
            <div className="queue__stats" aria-live="polite">
              <strong>{file.name}</strong>
              <span className="muted">
                {formatBytes(file.size)}
                {meta ? ` · ${meta.width}×${meta.height} · ${formatDuration(meta.duration)}` : ''}
              </span>
            </div>

            <div className="queue__actions">
              {mode === 'transcode' && (
                <>
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={busy}
                    onClick={() => void handleTranscode()}
                  >
                    {busy
                      ? `處理中 ${progress}%…`
                      : compressionMode === 'percent'
                        ? `開始壓縮至 ${compressionPlan.targetPercent}%（${currentSpec.shortLabel}）`
                        : `開始轉為 ${currentSpec.shortLabel}`}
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
                    disabled={busy}
                    onClick={() => void handleToGif()}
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
                  {busy ? `Rust 封裝中 ${progress}%…` : '抽離為無損 WAV'}
                </button>
              )}

              {mode === 'snapshot' && (
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={busy}
                  onClick={() => void handleSnapshot()}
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
                  {` · 耗時 ${result.durationMs}ms`}
                </span>
                {savings && result.mimeType.startsWith('video/') && !savings.reduced && (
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
                  alt={result.mimeType === 'image/gif' ? '轉換後的 GIF 動圖' : '擷取的影片封面'}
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
