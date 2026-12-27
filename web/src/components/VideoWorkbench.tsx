import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { describeAdjustment, hasAdjustment, NO_ADJUSTMENT } from '../lib/adjust-color';
import { AUDIO_FORMATS, fitBitrate, usualFormat, type AudioFormatId } from '../lib/audio-format';
import type { Size } from '../lib/crop-box';
import { keptSpans, paceSpans, Timeline, totalLength, type Span } from '../lib/cuts';
import { DENOISE_LEVELS, type DenoiseLevel } from '../lib/denoise';
import { errorMessage } from '../lib/error-message';
import { formatBytes, formatSavings } from '../lib/format';
import {
  BITRATE_PRESETS,
  describePercent,
  MAX_GIF_FRAMES,
  MAX_TARGET_PERCENT,
  MIN_TARGET_PERCENT,
  TARGET_MB_PRESETS,
  VIDEO_FPS_PRESETS,
  VIDEO_INPUT_ACCEPT,
  VIDEO_OUTPUT_FORMATS,
  VIDEO_RES_PRESETS,
  MAX_SOUND_SPEED,
  type CompressionMode,
  type VideoOutputFormatId,
  type VideoTransform,
  computeCompressionPlan,
  computeOutputDimensions,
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
  type TranscodeRequest,
  type VideoRunResult,
  runExtractAudio,
  runSnapshot,
  runVideoToGif,
  transcodeVideo,
} from '../lib/video-runner';
import { DEFAULT_ECHO } from '../lib/space';
import { describeTurn, UPRIGHT } from '../lib/turn';
import { ARRANGE_MAX_BYTES, ARRANGE_MAX_SEC, isArranged, lengthScale, type Arrangement } from '../lib/video-arrange-plan';
import { PLAY_ORDERS, PLAY_TIMES, timesLabel, type PlayOrder } from '../lib/play-order';
import { paddedArea, type VideoBackdrop } from '../lib/video-backdrop';
import { chooseCrop, exactCrop, turnedSize, type VideoCrop } from '../lib/video-crop';
import { FADE_SECONDS, type VideoFade } from '../lib/video-fade';
import { resolveGauge } from '../lib/video-gauge';
import type { VideoMark } from '../lib/video-mark';
import { formatName } from '../lib/image-encoders';
import { describeVideoProblem, type VideoProblem } from '../lib/video-problem';
import type { VideoRedaction } from '../lib/video-redact';
import { MB, minimumTargetBytes, planForSize, transcodeToSize, type SizeStage } from '../lib/video-target';
import type { OutputFormat } from '../types';
import { ActionBar } from './ActionBar';
import { AudioFormatFields, DenoiseField, useAudioFormats, VolumeField, type VolumeChoice } from './AudioFormatFields';
import { ContinueButton } from './ContinueButton';
import { ColorField } from './ColorField';
import { CropBox, CropChoices, CropShade } from './CropFields';
import { ColorFields } from './ColorFields';
import { CutFields, CutList, useSkipCuts } from './CutFields';
import { FilePicker } from './FilePicker';
import { Filmstrip } from './Filmstrip';
import { Fold } from './Fold';
import { FoldStack } from './FoldStack';
import { Hero } from './Hero';
import { moveRadio } from './ModeSwitch';
import { NumberField } from './NumberField';
import { RangeSelector } from './RangeSelector';
import { SilenceFields } from './SilenceFields';
import { CurrentEntry, useEntryMode, usePresets } from './ToolPane';
import { TurnFields } from './TurnFields';
import { SubtitleFields, SubtitlePreview, useSubtitles } from './SubtitleFields';
import { useVideoGauge, VideoGaugeFields, VideoGaugePreview } from './VideoGaugeFields';
import { useVideoMark, VideoMarkFields, VideoMarkPreview } from './VideoMarkFields';
import { useVideoRedactions, VideoRedactFields, VideoRedactPreview } from './VideoRedactFields';
import { VideoBackdropPreview } from './VideoBackdropPreview';
import { VideoFadePreview } from './VideoFadePreview';
import { VideoColorPreview } from './VideoColorPreview';
import { describePace, usePacePreview, useVideoPace, VideoPaceFields } from './VideoPaceFields';
import { VideoPreview } from './VideoPreview';
import { useSoundPreview, useVideoSound, VideoSongFields, VideoVoiceField, VideoVolumeFields } from './VideoSoundFields';

type VideoMode = 'transcode' | 'edit' | 'to-gif' | 'extract-audio' | 'snapshot';

const MODES: ReadonlyArray<{ id: VideoMode }> = [{ id: 'transcode' }, { id: 'edit' }, { id: 'to-gif' }, { id: 'extract-audio' }, { id: 'snapshot' }];

interface EncodeSettings {
  compressionMode: CompressionMode;
  targetPercent: number;
  targetMb: number;
  bitrate: number;
  maxWidth: number;
  /** 0 是維持原影格率。 */
  fps: number;
}

/** 壓縮要變小，剪輯要維持原樣，所以各有自己的預設值，也各自記住使用者改過的設定。 */
const ENCODE_DEFAULTS: Record<'transcode' | 'edit', EncodeSettings> = {
  transcode: { compressionMode: 'percent', targetPercent: 60, targetMb: 25, bitrate: 3_000_000, maxWidth: 1280, fps: 30 },
  edit: { compressionMode: 'source', targetPercent: 60, targetMb: 25, bitrate: 3_000_000, maxWidth: 0, fps: 0 },
};

const COMPRESSION_MODES: ReadonlyArray<{ id: CompressionMode; label: string }> = [
  { id: 'source', label: '原畫質' },
  { id: 'percent', label: '依原檔比例' },
  { id: 'size', label: '指定大小' },
  { id: 'bitrate', label: '指定位元率' },
];

const STAGE_LABELS: Record<SizeStage, string> = {
  sampling: '試壓幾個片段，決定畫質…',
  encoding: '處理中',
  retrying: '超過上限，降低畫質重做',
};

type SnapshotFormat = 'image/webp' | 'image/png' | 'image/jpeg';

interface VideoWorkbenchProps {
  wasmReady: boolean;
  encodeWav: (pcmBuffer: ArrayBuffer, sampleRate: number, channels: number) => Promise<ArrayBuffer>;
  /** 這個瀏覽器無法輸出的圖片格式。 */
  unsupported?: readonly OutputFormat[];
}

const GIF_WIDTH_PRESETS = [
  { label: '320 px（檔案小）', value: 320 },
  { label: '480 px（一般）', value: 480 },
  { label: '640 px（較清晰）', value: 640 },
  { label: '800 px（最清晰）', value: 800 },
] as const;

const GIF_FPS_PRESETS = [
  { label: '5 fps（檔案最小）', value: 5 },
  { label: '8 fps（一般）', value: 8 },
  { label: '10 fps（較流暢）', value: 10 },
  { label: '12 fps（更流暢）', value: 12 },
  { label: '15 fps（最流暢）', value: 15 },
] as const;

const NONE: readonly OutputFormat[] = [];
const NO_CUTS: readonly Span[] = [];
const NO_REDACTIONS: readonly VideoRedaction[] = [];
const NO_MARKS: readonly VideoMark[] = [];
/** 用到時才載入讀影格的元件。 */
async function* framesOf(file: File, size: Size, fromSec: number, toSec: number) {
  yield* (await import('../lib/follow-video')).videoFrames(file, size, fromSec, toSec);
}
/** 最短可以選取的片段。 */
const MIN_TRIM_SEC = 0.2;

/** 沒有剪輯時，結束時間欄位的數字。 */
const wholeEnd = (duration: number) => Number(duration.toFixed(2));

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
  const { compressionMode, targetPercent, targetMb, bitrate, maxWidth, fps } = encode[purpose];
  const setEncodeSettings = (patch: Partial<EncodeSettings>) =>
    setEncode((previous) => ({ ...previous, [purpose]: { ...previous[purpose], ...patch } }));
  /** 原畫質要連解析度與影格率一起保留。其他方式只在使用者沒改過時，才換成該方式的預設值。 */
  const chooseCompression = (next: CompressionMode) => {
    // 指定大小時解析度會自動決定，所以不先設上限。
    const defaultsFor = (mode: CompressionMode) => {
      if (mode === 'source') return { maxWidth: 0, fps: 0 };
      if (mode === 'size') return { maxWidth: 0, fps: 30 };
      return { maxWidth: ENCODE_DEFAULTS[purpose].maxWidth, fps: ENCODE_DEFAULTS[purpose].fps };
    };
    const before = defaultsFor(compressionMode);
    const untouched = maxWidth === before.maxWidth && fps === before.fps;
    setEncodeSettings({ compressionMode: next, ...((next === 'source' || untouched) && defaultsFor(next)) });
  };
  const videoPace = useVideoPace();
  /** 取出聲音的格式；null 時由瀏覽器支援的格式決定。 */
  const [audioFormatId, setAudioFormatId] = useState<AudioFormatId | null>(null);
  const [chosenAudioBitrate, setAudioBitrate] = useState(128_000);
  const [audioVolume, setAudioVolume] = useState<VolumeChoice>('original');
  const [audioDenoise, setAudioDenoise] = useState<DenoiseLevel | null>(null);
  const audioFormats = useAudioFormats();
  const audioFormat = AUDIO_FORMATS.find(({ id }) => id === (audioFormatId ?? usualFormat(audioFormats)))!;
  const audioBitrate = fitBitrate(audioFormat.id, chosenAudioBitrate);
  const [arrangement, setArrangement] = useState<Arrangement>({ order: 'forward', times: 1 });
  const [fadeChoice, setFade] = useState<VideoFade>({ inSec: 0, outSec: 0, color: '#000000' });

  const [gifMaxWidth, setGifMaxWidth] = useState<number>(480);
  const [gifFps, setGifFps] = useState<number>(8);
  const [movingChoice, setMovingTarget] = useState<'gif' | 'webp'>('gif');
  const noWebp = unsupported.includes('image/webp');
  const movingTarget = noWebp ? 'gif' : movingChoice;
  const [snapshotChoice, setSnapshotFormat] = useState<SnapshotFormat>('image/webp');
  const snapshotFormat = unsupported.includes(snapshotChoice) ? 'image/jpeg' : snapshotChoice;

  const [trimStart, setTrimStart] = useState<number>(0);
  const [trimEnd, setTrimEnd] = useState<number>(0);
  const [cuts, setCuts] = useState(NO_CUTS);
  /** 展開「時間裁切」之後才讀取各個時間的畫面。 */
  const [trimOpen, setTrimOpen] = useState(false);
  const [turn, setTurn] = useState(UPRIGHT);
  const [colorChoice, setColorChoice] = useState(NO_ADJUSTMENT);
  /** 展開時預覽就留在上方，拖曳滑桿才看得到效果。 */
  const [colorOpen, setColorOpen] = useState(false);
  const [cropChoice, setCrop] = useState<VideoCrop | null>(null);
  /** 換成其他比例時放不下的部分：裁掉，或保留整個畫面再補滿四周。 */
  const [filling, setFilling] = useState<'cut' | VideoBackdrop['kind']>('cut');
  const [fillColor, setFillColor] = useState('#000000');

  const [file, setFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ width: number; height: number; duration: number } | null>(null);

  /** 影片本身沒有聲音。只在指定大小或加配樂時檢查。 */
  const [silent, setSilent] = useState(false);

  /** 播放器顯示不出畫面的原因，以及還能做什麼。 */
  const [problem, setProblem] = useState<VideoProblem | null>(null);
  const fileRef = useRef<File | null>(null);

  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState<SizeStage>('encoding');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<VideoRunResult | null>(null);
  /** 產生結果時的設定；之後改過設定，就要提醒下載的是先前的結果。 */
  const [resultSettings, setResultSettings] = useState('');

  /** 從首頁的某個功能進來時，把那一組設定排在最前面並展開。 */
  const entry = useContext(CurrentEntry);
  const part = entry?.mode === mode ? entry.part : undefined;

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoMark = useVideoMark(videoRef);
  const videoGauge = useVideoGauge(videoRef);
  const videoRedact = useVideoRedactions(videoRef);
  /** 展開「打碼」時才顯示方框，不會擋住裁切的操作。 */
  const [redactOpen, setRedactOpen] = useState(false);
  const [markOpen, setMarkOpen] = useState(false);
  const videoSubtitles = useSubtitles();
  const videoSound = useVideoSound(silent, videoPace.speed > MAX_SOUND_SPEED && videoPace.parts.every((part) => part.speed > MAX_SOUND_SPEED));

  /** 畫面不裁切、四周補滿：橫的補成直式，直的補成方形。要等知道影片的方向才能選。 */
  const fillAround = (frame: { width: number; height: number }) => {
    setCrop(chooseCrop(frame.width >= frame.height ? '9:16' : '1:1', frame, null));
    setFilling('blur');
  };
  /** 換功能時還在原本的模式，所以直接改轉檔用的那一份設定。 */
  const presetEncode = (choose: (previous: EncodeSettings) => EncodeSettings) =>
    setEncode((previous) => ({ ...previous, transcode: choose(previous.transcode) }));
  const applyPreset = usePresets({
    compress: (on) => presetEncode((previous) => (!on || previous.compressionMode === 'source' ? ENCODE_DEFAULTS.transcode : previous)),
    convert: (on) => presetEncode(() => (on ? ENCODE_DEFAULTS.edit : ENCODE_DEFAULTS.transcode)),
    timelapse: (on) => videoPace.setSpeed(on ? 8 : 1),
    reverse: (on) => setArrangement((previous) => ({ ...previous, order: on ? 'backward' : 'forward' })),
    repeat: (on) => setArrangement((previous) => ({ ...previous, times: on ? 2 : 1 })),
    fade: (on) => setFade((previous) => ({ ...previous, inSec: on ? 1 : 0, outSec: on ? 1 : 0 })),
    countdown: (on) => videoGauge.chooseClock(on ? 'down' : null),
    progress: (on) => videoGauge.chooseBar(on ? 'bottom' : null),
    webp: (on) => setMovingTarget(on ? 'webp' : 'gif'),
    mute: (on) => videoSound.setKeep(!on),
    denoise: (on) => videoSound.setNoise(on ? 'normal' : null),
    echo: (on) => videoSound.setSpace(on ? DEFAULT_ECHO : null),
    mp3: (on) => {
      setAudioFormatId(on ? 'mp3' : null);
      setAudioBitrate(on ? 192_000 : 128_000);
    },
    fill: (on) => {
      if (on && meta?.width) fillAround(turnedSize(meta, turn.rotation));
    },
  }, file !== null);
  useEntryMode(MODES, busy, (next, entered) => {
    setMode(next);
    setError(null);
    applyPreset(entered);
  });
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
    setCuts(NO_CUTS);
    videoPace.reset();
    setTurn(UPRIGHT);
    setCrop(null);
    setFilling('cut');
    setColorChoice(NO_ADJUSTMENT);
    videoMark.forgetTimes();
    videoRedact.reset();
    fileRef.current = selected;
    setFile(selected);
    setVideoUrl(URL.createObjectURL(selected));
  };

  const applyMeta = (width: number, height: number, duration: number) => {
    setMeta({ width, height, duration });
    if (entry?.feature?.preset === 'fill' && width > 0) fillAround({ width, height });
    setTrimStart(0);
    setTrimEnd(wholeEnd(duration));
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

  /** 剪掉中間、倒轉或重複時聲音要重新編碼；較舊的 Safari 只能編碼畫面。 */
  const cannotEncodeSound = (cuts.length > 0 || videoPace.parts.length > 0 || isArranged(arrangement)) && typeof AudioEncoder === 'undefined';
  // 指定大小時要知道有沒有聲音，才能把空間都用在畫面上；調整聲音時要說明沒有聲音可以調。
  const needsAudioInfo = compressionMode === 'size' || videoSound.needsInfo || cannotEncodeSound;
  useEffect(() => {
    setSilent(false);
    if (!file || !needsAudioInfo) return;
    let active = true;
    void inspect(file).then((info) => {
      if (active) setSilent(info?.hasAudio === false);
    });
    return () => {
      active = false;
    };
  }, [file, needsAudioInfo]);

  const baseName = file ? file.name.replace(/\.[^/.]+$/, '') : 'video';
  const currentSpec = getVideoFormatSpec(formatId);

  const trimRange = useMemo(
    () => normalizeTrimRange(trimStart, trimEnd, meta?.duration ?? 0),
    [trimStart, trimEnd, meta?.duration],
  );
  /** 留下的各段；全部剪掉時是空的。 */
  const spans = useMemo(() => keptSpans(trimRange, cuts), [trimRange, cuts]);
  /** 各段的速度；取出聲音與擷取畫面不變速。 */
  const paced = useMemo(
    () => (videoPace.parts.length === 0 || mode === 'extract-audio' || mode === 'snapshot' ? spans : paceSpans(spans, videoPace.parts, videoPace.speed)),
    [spans, videoPace.parts, videoPace.speed, mode],
  );
  const timeline = useMemo(() => new Timeline(paced), [paced]);
  const isPaced = paced !== spans;
  /** 各段有自己的速度時，整部就不用再變速。 */
  const speed = isPaced ? 1 : videoPace.speed;
  const clip = {
    trimStartSec: spans[0]?.startSec ?? trimRange.startSec,
    trimEndSec: spans.at(-1)?.endSec ?? trimRange.endSec,
    ...((spans.length > 1 || timeline.isPaced) && { kept: paced }),
  };
  const clipSec = totalLength(spans);
  const outputSec = timeline.length / speed;
  useSkipCuts(videoRef, cuts);
  usePacePreview(videoRef, timeline);

  /** 轉好方向之後的畫面。 */
  const frame = turnedSize(meta ?? { width: 0, height: 0 }, turn.rotation);
  /** 自由調整沒有固定的比例，只能裁切。 */
  const keepsWhole = filling !== 'cut' && cropChoice !== null && cropChoice.id !== 'free';
  const padded = keepsWhole && !problem ? paddedArea(cropChoice.id, frame) : null;
  const crop = padded ?? (problem || keepsWhole ? null : exactCrop(cropChoice, frame));
  const fill = useMemo<VideoBackdrop>(() => (filling === 'color' ? { kind: 'color', color: fillColor } : { kind: 'blur' }), [filling, fillColor]);
  const backdrop = padded && fill;
  /** 可以在預覽上拖曳的範圍。 */
  const cropBox = keepsWhole ? null : cropChoice;
  const kept = padded ? computeOutputDimensions(meta?.width ?? 0, meta?.height ?? 0, 0, turn.rotation, padded) : crop ?? frame;
  const transform: VideoTransform = { ...turn, crop };
  const color = problem || !hasAdjustment(colorChoice) ? null : colorChoice;
  const redactions = problem ? NO_REDACTIONS : videoRedact.items;
  const marks = problem ? NO_MARKS : videoMark.marks;
  const subtitles = problem ? null : videoSubtitles.subtitles;
  const showsPicture = problem === null && mode !== 'extract-audio';
  /** 留下的畫面在原檔裡占多大；裁掉的部分不該算進輸出的大小。 */
  const keptBytes = (file?.size ?? 0) * (crop ? Math.min(1, (crop.width * crop.height) / (frame.width * frame.height)) : 1);

  /** 輸出是影片的模式；聲音與播放順序的設定只用在這裡。 */
  const encodesVideo = mode === 'transcode' || mode === 'edit';
  const fade = encodesVideo && (fadeChoice.inSec > 0 || fadeChoice.outSec > 0) ? fadeChoice : null;
  /** 計時與進度條；擷取單一畫面時用不到。 */
  const gauge = problem !== null || !(encodesVideo || mode === 'to-gif') ? null : resolveGauge(videoGauge.choice, timeline, speed, encodesVideo && arrangement.order === 'backward');
  useSoundPreview(videoRef, file, encodesVideo ? videoSound.sound : null, paced);
  const wantsAudio = videoSound.wanted;

  const planInput = {
    fileSizeBytes: keptBytes,
    durationSec: meta?.duration ?? 0,
    ...clip,
    /** 各段速度不同時用平均的。 */
    speed: outputSec > 0 ? clipSec / outputSec : 1,
    keepAudio: wantsAudio,
  };
  const compressionPlan = computeCompressionPlan({ ...planInput, targetPercent });
  const sourcePlan = computeSourcePlan({ ...planInput, fps, width: kept.width, height: kept.height });

  const targetBytes = Math.round(targetMb * MB);
  const sourceBps = meta?.duration ? (keptBytes * 8) / meta.duration : 0;
  /** 倒回來或重複播放時，輸出是片段的幾倍長。 */
  const scale = lengthScale(arrangement);
  const arranged = isArranged(arrangement);
  const hasAudio = wantsAudio && (videoSound.sound.music !== null || !silent);
  const sizePlanFor = () => planForSize({
    targetBytes,
    seconds: outputSec * scale,
    ...computeOutputDimensions(meta?.width ?? 0, meta?.height ?? 0, maxWidth, turn.rotation, crop),
    fps,
    hasAudio,
    formatId,
    maxVideoBitsPerSecond: sourcePlan.videoBitsPerSecond,
    source: { bitsPerSecond: sourceBps, width: kept.width, height: kept.height },
  });
  const sizePlan = compressionMode === 'size' && meta ? sizePlanFor() : null;
  const minimumBytes = minimumTargetBytes(outputSec * scale, hasAudio, sourceBps);
  const clipBytes = ((sourceBps * clipSec) / 8) * scale;
  const sizeProblem = sizePlan && encodesVideo && targetBytes < Math.min(minimumBytes, clipBytes)
    ? `${minimumBytes < clipBytes ? `這段影片至少要 ${(Math.ceil((minimumBytes / MB) * 10) / 10).toFixed(1)} MB 才看得清楚` : `這段影片本來就只有約 ${formatBytes(clipBytes)}，很難再縮小`}。請提高檔案大小上限${hasAudio ? '、剪短片段，或取消「保留聲音」' : '或剪短片段'}。`
    : null;

  const plannedBps = { source: sourcePlan, percent: compressionPlan, size: sizePlan, bitrate: null }[compressionMode]?.videoBitsPerSecond ?? bitrate;
  const arrangeProblem = !arranged || !meta || !encodesVideo ? null
    : !fastFormats.has(formatId) ? '這個瀏覽器用這個格式不能倒著播或重複播放。請改選其他輸出格式，或在「倒轉與重複」改回原本的順序'
    : cannotEncodeSound && hasAudio ? '這個瀏覽器不能把聲音倒著播或重複播放。請更新瀏覽器，或在「音量」取消「保留聲音」'
    : outputSec > ARRANGE_MAX_SEC ? '倒著播或重複播放時，片段最長 5 分鐘。請先在「時間裁切」剪短'
    : (plannedBps * outputSec * scale) / 8 > ARRANGE_MAX_BYTES ? '輸出的影片會超過 1.5 GB。請減少重複次數，或剪短片段'
    : null;

  const cutProblem = spans.length === 0 && meta && mode !== 'snapshot' ? '選取的範圍全部剪掉了。請在「時間裁切」還原其中一段，或改選其他範圍'
    : spans.length < 2 || !encodesVideo ? null
    : !fastFormats.has(formatId) ? '這個瀏覽器用這個格式不能剪掉中間。請改選其他輸出格式，或在「時間裁切」還原剪掉的部分'
    : cannotEncodeSound && hasAudio ? '這個瀏覽器不能剪掉聲音的中間。請更新瀏覽器，或在「音量」取消「保留聲音」'
    : null;

  const speedProblem = !encodesVideo ? null
    : timeline.isPaced && !fastFormats.has(formatId) ? '這個瀏覽器用這個格式不能只改一段的速度。請改選其他輸出格式，或在「播放速度」刪除那幾段'
    : timeline.isPaced && cannotEncodeSound && hasAudio ? '這個瀏覽器不能只改一段聲音的速度。請更新瀏覽器，或在「音量」取消「保留聲音」'
    : speed > MAX_SOUND_SPEED && !fastFormats.has(formatId) ? '這個瀏覽器用這個格式不能加快超過 2 倍。請改選其他輸出格式，或把「播放速度」改成 2x 以下'
    : null;

  const gifFrames = Math.round(outputSec * gifFps);
  /** 影格還放得下的長度。 */
  const gifMaxSec = Math.floor(timeline.toSource((MAX_GIF_FRAMES / gifFps) * speed) - trimRange.startSec);

  /** 這個模式要用到畫面，但瀏覽器解不開。 */
  const noPicture = problem !== null && mode !== 'extract-audio' && !(problem.canTranscode && encodesVideo);

  /** 改了範圍就把畫面移到剛改的那一端，看得到剪在哪裡。 */
  const selectRange = (start: number, end: number) => {
    const next = { start: Number(start.toFixed(2)), end: Number(end.toFixed(2)) };
    setTrimStart(next.start);
    setTrimEnd(next.end);
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    video.currentTime = next.start !== trimRange.startSec ? next.start : next.end;
  };

  // 影片資訊還沒讀完就能開始處理；讀完後才知道的長度不算改設定。
  const whole = !meta || (cuts.length === 0 && trimStart === 0 && trimEnd === wholeEnd(meta.duration));
  const settings = JSON.stringify([
    mode, formatId, encode[purpose], (encodesVideo || mode === 'to-gif') && videoPace.key, encodesVideo && [arrangement, fade, videoSound.key], gauge, movingTarget, gifMaxWidth, gifFps, snapshotFormat, !whole && spans, transform, backdrop, color, redactions, marks.length > 0 && videoMark.key, subtitles, mode === 'extract-audio' && [audioFormat.id, audioFormat.id !== 'wav' && audioBitrate, audioVolume, audioDenoise],
  ]);
  const outdated = result !== null && resultSettings !== settings;

  const clearPreviousResult = () => {
    setResultSettings(settings);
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
    setStage('encoding');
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
      if (isCurrent()) setError(errorMessage(err, failure));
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
      size: sizePlanFor(),
      bitrate: { videoBitsPerSecond: bitrate, audioBitsPerSecond: wantsAudio ? 128_000 : 0 },
    }[compressionMode];
    const request = {
      file,
      videoUrl,
      baseName,
      formatId,
      maxWidth,
      fps,
      keepQuality: compressionMode === 'source',
      videoBitsPerSecond,
      audioBitsPerSecond,
      keepAudio: wantsAudio,
      speed,
      ...clip,
      ...transform,
      backdrop,
      color,
      redactions,
      marks,
      subtitles,
      gauge,
      fade,
      soundFade: fade,
      durationSec: meta?.duration ?? 0,
    };
    const transcode = async (next: TranscodeRequest) => {
      const convert = (plain: TranscodeRequest) => transcodeVideo(plain, fastFormats);
      const { sound, changes } = videoSound;
      if (!arranged && !changes) return convert(next);
      // 倒轉與混音的元件較大，用到時才載入。
      if (!changes) return (await import('../lib/video-arrange')).arrangeVideo(next, arrangement, convert);
      const { transcodeWithSound } = await import('../lib/video-sound');
      if (!arranged) return transcodeWithSound(next, sound, convert);
      // 先排好順序再處理聲音：原本的聲音跟著畫面倒轉，配樂照常往前播。
      const { arrangeVideo } = await import('../lib/video-arrange');
      const picture = await arrangeVideo({
        ...next, keepAudio: sound.originalVolume > 0, soundFade: null, onProgress: (percent) => next.onProgress(Math.round(percent * 0.9)),
      }, arrangement, convert);
      if (!picture) return null;
      return transcodeWithSound({
        ...next, file: new File([picture.blob!], picture.fileName), speed: 1, trimStartSec: 0, kept: undefined,
        onProgress: (percent) => next.onProgress(Math.round(80 + percent * 0.2)),
      }, sound, async () => picture);
    };
    void run((job) => {
      if (compressionMode !== 'size') return transcode({ ...request, ...job });
      return transcodeToSize({
        request: { ...request, ...job },
        targetBytes,
        plan: sizePlan ?? sizePlanFor(),
        onStage: setStage,
        scale,
        transcode,
      });
    }, '無法處理這部影片，請重試或改選其他輸出格式');
  };

  const movingName = movingTarget === 'gif' ? 'GIF' : 'WebP';
  const handleToGif = () => {
    if (!file || !videoUrl) return;
    void run((job) => runVideoToGif({
      videoUrl,
      baseName,
      target: movingTarget,
      maxWidth: gifMaxWidth,
      fps: gifFps,
      speed,
      ...clip,
      ...transform,
      backdrop,
      color,
      redactions,
      marks,
      subtitles,
      gauge,
      durationSec: meta?.duration ?? 0,
      ...job,
    }), `無法轉成 ${movingName}，請縮短片段再試`);
  };

  const handleExtractAudio = () => {
    if (!file) return;
    void run((job) => runExtractAudio({
      file,
      baseName,
      ...clip,
      durationSec: meta?.duration ?? 0,
      formatId: audioFormat.id,
      bitrate: audioBitrate,
      volume: audioVolume,
      denoise: audioDenoise,
      encodeWav,
      ...job,
    }), '這部影片沒有聲音，或瀏覽器不支援它的聲音格式');
  };

  const handleSnapshot = () => {
    const videoEl = videoRef.current;
    if (!videoEl || !file) return;
    void run(() => runSnapshot({
      videoEl,
      baseName,
      format: snapshotFormat,
      ...transform,
      backdrop,
      color,
      redactions,
      marks,
      subtitles,
    }), '無法擷取畫面，請重試');
  };

  const savings = useMemo(() => {
    if (!file || !result) return null;
    return formatSavings(file.size, result.byteLength);
  }, [file, result]);

  // 收合時顯示在標題旁，讓使用者不展開也知道會怎麼處理。
  const speedLabel = describePace(videoPace);
  const maxWidthLabel = compressionMode === 'size' && maxWidth === 0 ? '自動解析度' : VIDEO_RES_PRESETS.find(({ value }) => value === maxWidth)?.label.replace(/（.*/, '');
  const fpsLabel = fps ? `${fps} fps` : '原影格率';
  const compressionLabel = { source: '原畫質', percent: `原檔的 ${targetPercent}%`, size: `${targetMb} MB 以內`, bitrate: `${bitrate / 1_000_000} Mbps` }[compressionMode];
  // 只列收在裡面的設定；上方已經看得到的不重複。
  const compressing = mode === 'transcode' && part !== 'format';
  const outputSummary = [part !== 'format' && currentSpec.shortLabel, !compressing && compressionLabel, maxWidthLabel, fpsLabel].filter(Boolean).join(' · ');
  const trimmed = meta && trimRange.clipDurationSec < meta.duration - 0.05;
  const outputLength = outputSec < 60 ? `${outputSec.toFixed(1)} 秒` : formatDuration(outputSec);
  const outputSeconds = Math.abs(outputSec - clipSec) > 0.05 && mode !== 'extract-audio' ? `，變速後約 ${outputLength}` : '';
  const cutCount = cuts.filter(({ startSec, endSec }) => startSec < trimRange.endSec && endSec > trimRange.startSec).length;
  const trimSummary = `${[
    trimmed && `${formatTimestamp(trimRange.startSec)} – ${formatTimestamp(trimRange.endSec)}`,
    cutCount > 0 && `剪掉 ${cutCount} 段`,
  ].filter(Boolean).join('，')}${trimmed || cutCount ? '，共' : '整部'} ${clipSec.toFixed(1)} 秒${outputSeconds}`;
  const arrangeSummary = [
    arrangement.order !== 'forward' && PLAY_ORDERS.find(({ id }) => id === arrangement.order)!.label,
    arrangement.times > 1 && timesLabel(arrangement.times),
    arranged && `共約 ${(outputSec * scale).toFixed(1)} 秒`,
  ].filter(Boolean).join('，') || '照原本的順序播一次';
  const fadeSummary = [
    fadeChoice.inSec > 0 && `淡入 ${fadeChoice.inSec} 秒`, fadeChoice.outSec > 0 && `淡出 ${fadeChoice.outSec} 秒`,
  ].filter(Boolean).join('，') || '無';
  const cropSummary = padded ? `${cropChoice!.id}，四周補${filling === 'color' ? '單一顏色' : '模糊的畫面'}` : crop ? `${cropChoice!.id === 'free' ? '' : `${cropChoice!.id}，`}留下 ${crop.width} × ${crop.height}` : '整個畫面';

  /** 倒著播時開頭與結尾對調，預覽是照原本的順序，所以不顯示。 */
  const showsFade = fade !== null && arrangement.order === 'forward';

  const markBlocked = showsPicture && !videoMark.ready;
  const markMissing = showsPicture ? videoMark.missing : '';

  const encodeAction = {
    label: compressionMode === 'percent'
      ? `壓縮到 ${compressionPlan.targetPercent}%（${currentSpec.shortLabel}）`
      : compressionMode === 'size' ? `壓縮到 ${targetMb} MB 以內（${currentSpec.shortLabel}）`
      : mode === 'edit' ? `輸出 ${currentSpec.shortLabel}` : `轉成 ${currentSpec.shortLabel}`,
    blocked: noPicture || !meta || sizeProblem !== null || arrangeProblem !== null || cutProblem !== null || speedProblem !== null || markBlocked,
    start: handleTranscode,
  };
  const action = {
    transcode: encodeAction,
    edit: encodeAction,
    'to-gif': { label: `轉成 ${movingName}`, blocked: noPicture || !meta || markBlocked || cutProblem !== null, start: handleToGif },
    'extract-audio': { label: `取出音訊（${audioFormat.name}）`, blocked: (audioFormat.id === 'wav' && !wasmReady) || cutProblem !== null, start: handleExtractAudio },
    snapshot: { label: '擷取目前畫面', blocked: noPicture || markBlocked, start: handleSnapshot },
  }[mode];
  const extension = result?.fileName.split('.').pop();
  const resultFormat = result?.mimeType.startsWith('audio/') ? AUDIO_FORMATS.find(({ mimeType }) => mimeType === result.mimeType)?.name
    : result?.mimeType.startsWith('image/') ? formatName(result.mimeType) : extension === 'webm' ? 'WebM' : extension?.toUpperCase();
  const fileSummary = file && [
    formatBytes(file.size),
    meta && meta.width > 0 && `${meta.width} × ${meta.height}`,
    meta && formatDuration(meta.duration),
  ].filter(Boolean).join(' · ');
  const resultSummary = file && result && (result.mimeType.startsWith('video/')
    ? `${formatBytes(file.size)} → ${formatBytes(result.byteLength)}（${savings!.label}）`
    : formatBytes(result.byteLength));

  const compressionFields = (
    <div className="video-compress-box">
      <div className="video-compress-box__head">
        <span className="field__label">壓縮方式</span>
        <div className="transform-toolbar" role="radiogroup" aria-label="壓縮方式" onKeyDown={moveRadio}>
          {COMPRESSION_MODES.filter(({ id }) => part !== 'compress' || id !== 'source').map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={compressionMode === id}
              tabIndex={compressionMode === id ? 0 : -1}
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
          盡量維持原檔的畫質{file && meta ? `，預估約 ${formatBytes(sourcePlan.estimatedBytes * scale)}，超過 30 fps 的影片會更大` : ''}。只剪掉結尾時，畫質通常完全不變。
        </p>
      )}
      {compressionMode === 'percent' && (
        <div className="video-percent-control">
          <div className="video-percent-control__row">
            <label htmlFor="video-target-percent" className="field__label">
              目標檔案大小：原檔的 <strong>{compressionPlan.targetPercent}%</strong>（{describePercent(compressionPlan.targetPercent)}）
            </label>
            <span className="muted">
              {file && meta
                ? `預估約 ${formatBytes(compressionPlan.estimatedBytes * scale)} · ${(compressionPlan.videoBitsPerSecond / 1_000_000).toFixed(2)} Mbps`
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
        </div>
      )}
      {compressionMode === 'size' && (
        <div className="video-percent-control">
          <NumberField id="video-target-mb" label="檔案大小上限（MB）" value={targetMb} min={0.1} max={2000} decimals={1}
            onChange={(next) => setEncodeSettings({ targetMb: next })} />
          <div className="transform-toolbar" role="group" aria-label="常用的檔案大小">
            {TARGET_MB_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                aria-pressed={targetMb === preset}
                className={`btn btn--secondary btn--compact ${targetMb === preset ? 'btn--active' : ''}`}
                onClick={() => setEncodeSettings({ targetMb: preset })}
              >
                {preset} MB
              </button>
            ))}
          </div>
          <p className="muted">
            {!file || !sizePlan
              ? '自動決定畫質與解析度，結果不會超過上限。'
              : file.size <= targetBytes
                ? `原檔 ${formatBytes(file.size)}，已經在上限內，不必再壓縮。`
                : `預計輸出 ${sizePlan.width} × ${sizePlan.height}。畫面太複雜時會再縮小，讓檔案不超過上限。`}
          </p>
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
              {supported ? '' : '（這個瀏覽器無法輸出）'}
            </option>
          );
        })}
      </select>
    </div>
  );
  const paceFields = meta && (
    <VideoPaceFields id="video" videoPace={videoPace} player={videoRef} durationSec={meta.duration} kept={spans} outputLength={outputLength}
      hasSound={encodesVideo && !silent} isRealtime={encodesVideo && !fastFormats.has(formatId)} disabled={busy} />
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
          影格率（fps）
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

  const cutNote = problem ? undefined : '上面的預覽播放時會跳過剪掉的部分。';
  const folds = [
    file && meta && mode !== 'snapshot' && !noPicture && (
      <Fold key="trim" title="時間裁切" value={trimSummary} changed={!!trimmed || cuts.length > 0} open={mode !== 'transcode'} onToggle={setTrimOpen}>
        <RangeSelector duration={meta.duration} start={trimRange.startSec} end={trimRange.endSec} cuts={cuts}
          minSeconds={Math.min(MIN_TRIM_SEC, meta.duration)} disabled={busy} onChange={selectRange}>
          {trimOpen && file && meta.width > 0 && <Filmstrip file={file} durationSec={meta.duration} />}
        </RangeSelector>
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
        <CutFields selected={trimRange} whole={{ startSec: 0, endSec: meta.duration }} cuts={cuts} disabled={busy}
          note={cutNote} listElsewhere={part === 'silence'} onRestore={setCuts}
          onCut={(next) => {
            setCuts(next);
            setTrimStart(0);
            setTrimEnd(Number(meta.duration.toFixed(2)));
          }} />
        {mode === 'to-gif' && gifFrames > MAX_GIF_FRAMES && (
          <p className="field__hint">
            最多 {MAX_GIF_FRAMES} 張影格，這段太長，動作會一頓一頓的。
            <button type="button" className="btn btn--ghost btn--compact" onClick={() => setTrimEnd(Number((trimRange.startSec + gifMaxSec).toFixed(2)))}>
              只用前 {gifMaxSec} 秒
            </button>
          </p>
        )}
      </Fold>
    ),
    file && meta && (encodesVideo || mode === 'extract-audio') && (
      <Fold key="silence" title="自動剪掉停頓" value="找出安靜的地方，一次剪掉">
        <SilenceFields source={file} selected={trimRange} cuts={cuts} disabled={busy} onCut={setCuts}
          measure={(onProgress, signal) => import('../lib/video-levels').then(({ measureVideo }) => measureVideo(file, meta.duration, onProgress, signal))} />
        {part === 'silence' && <CutList cuts={cuts} disabled={busy} note={cutNote} onRestore={setCuts} />}
      </Fold>
    ),
    mode === 'extract-audio' && (
      <Fold key="denoise" title="去除雜音" value={DENOISE_LEVELS.find(({ id }) => id === audioDenoise)?.label ?? '不去除'} changed={audioDenoise !== null}>
        <DenoiseField label="強度" value={audioDenoise} disabled={busy} onChange={setAudioDenoise} />
      </Fold>
    ),
    mode === 'extract-audio' && (
      <Fold key="volume" title="音量" value={audioVolume === 'peak' ? '調到最大' : audioVolume === 'original' ? '維持原本' : `${audioVolume} LUFS`} changed={audioVolume !== 'original'}>
        <VolumeField peak value={audioVolume} disabled={busy} hint="太大聲的瞬間會自動壓低。" onChange={setAudioVolume} />
      </Fold>
    ),
    meta && encodesVideo && !noPicture && (
      <Fold key="speed" title="播放速度" value={speedLabel} changed={videoPace.speed !== 1 || videoPace.parts.length > 0}>
        {paceFields}
      </Fold>
    ),
    meta && meta.width > 0 && showsPicture && (
      <Fold key="crop" title="裁切與比例" value={cropSummary} changed={cropChoice !== null}>
        <CropChoices frame={frame} crop={cropChoice} onChange={setCrop} />
        {cropChoice && cropChoice.id !== 'free' && (
          <div className="field-grid">
            <label className="field">
              <span className="field__label">放不下的部分</span>
              <select className="field__input" value={filling} onChange={(event) => setFilling(event.currentTarget.value as typeof filling)}>
                <option value="cut">裁掉</option>
                <option value="blur">不裁切，四周補模糊的畫面</option>
                <option value="color">不裁切，四周補單一顏色</option>
              </select>
            </label>
            {filling === 'color' && <ColorField id="video-fill-color" label="四周的顏色" value={fillColor} onChange={setFillColor} />}
          </div>
        )}
        {cropBox && <p className="field__hint">拖曳預覽上的方框選擇要留下的部分；可以邊播放邊確認主角有沒有出框。</p>}
      </Fold>
    ),
    meta && mode !== 'extract-audio' && !noPicture && (
      <Fold key="turn" title="旋轉與翻轉" value={describeTurn(turn)} changed={describeTurn(turn) !== describeTurn(UPRIGHT)}>
        <TurnFields value={{ turn, crop: cropChoice }} source={meta} onChange={(next) => {
          setTurn(next.turn);
          setCrop(next.crop);
        }} />
      </Fold>
    ),
    meta && meta.width > 0 && showsPicture && (
      <Fold key="color" title="調色" value={describeAdjustment(colorChoice)} changed={hasAdjustment(colorChoice)} onToggle={setColorOpen}>
        <div className="video-color">
          <ColorFields value={colorChoice} disabled={busy} onChange={(change) => setColorChoice({ ...colorChoice, ...change })} />
        </div>
      </Fold>
    ),
    meta && meta.width > 0 && showsPicture && (
      <Fold key="redact" title="打碼" value={videoRedact.summary} changed={redactions.length > 0} onToggle={setRedactOpen}>
        <VideoRedactFields videoRedact={videoRedact} player={videoRef} source={meta} durationSec={meta.duration} kept={mode === 'snapshot' ? null : spans} disabled={busy}
          readFrames={(from, to) => framesOf(file!, meta, from, to)} />
      </Fold>
    ),
    meta && meta.width > 0 && showsPicture && (
      <Fold key="mark" title="文字或商標" value={videoMark.summary} changed={videoMark.on} onToggle={setMarkOpen}>
        <VideoMarkFields videoMark={videoMark} player={videoRef} durationSec={meta.duration} kept={mode === 'snapshot' ? null : spans} disabled={busy} />
      </Fold>
    ),
    meta && meta.width > 0 && showsPicture && (
      <Fold key="subtitles" title="字幕" value={videoSubtitles.summary} changed={subtitles !== null}>
        <SubtitleFields videoSubtitles={videoSubtitles} player={videoRef} durationSec={meta.duration} kept={mode === 'snapshot' ? null : spans}
          baseName={baseName} disabled={busy} />
      </Fold>
    ),
    meta && meta.width > 0 && showsPicture && mode !== 'snapshot' && (
      <Fold key="gauge" title="倒數與進度條" value={videoGauge.summary} changed={videoGauge.on}>
        <VideoGaugeFields videoGauge={videoGauge} player={videoRef} durationSec={meta.duration} kept={spans} speed={outputSec > 0 ? clipSec / outputSec : 1} arranged={encodesVideo && arranged} disabled={busy} />
      </Fold>
    ),
    meta && encodesVideo && !noPicture && (
      <Fold key="order" title="倒轉與重複" value={arrangeSummary} changed={arranged}>
        <div className="controls-grid">
          <div className="field">
            <label htmlFor="video-order" className="field__label">播放順序</label>
            <select id="video-order" className="field__input" value={arrangement.order}
              onChange={(event) => setArrangement({ ...arrangement, order: event.currentTarget.value as PlayOrder })}>
              {PLAY_ORDERS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="video-times" className="field__label">重複播放</label>
            <select id="video-times" className="field__input" value={arrangement.times}
              onChange={(event) => setArrangement({ ...arrangement, times: Number(event.currentTarget.value) })}>
              {PLAY_TIMES.map((times) => <option key={times} value={times}>{timesLabel(times)}</option>)}
            </select>
          </div>
        </div>
        {arranged && <p className="field__hint">
          上面的預覽不會改變，完成後才看得到效果。{arrangement.order !== 'forward' && wantsAudio && '聲音也會倒著播，不要的話可以在「音量」取消「保留聲音」。'}
        </p>}
      </Fold>
    ),
    meta && encodesVideo && !noPicture && (
      <Fold key="fade" title="淡入淡出" value={fadeSummary} changed={fade !== null}>
        <div className="controls-grid">
          {([['inSec', '開頭淡入', '不淡入'], ['outSec', '結尾淡出', '不淡出']] as const).map(([side, label, none]) => (
            <label key={side} className="field">
              <span className="field__label">{label}</span>
              <select className="field__input" value={fadeChoice[side]}
                onChange={(event) => setFade({ ...fadeChoice, [side]: Number(event.currentTarget.value) })}>
                {FADE_SECONDS.map((seconds) => <option key={seconds} value={seconds}>{seconds ? `${seconds} 秒` : none}</option>)}
              </select>
            </label>
          ))}
          {fade && (
            <label className="field">
              <span className="field__label">顏色</span>
              <select className="field__input" value={fadeChoice.color} onChange={(event) => setFade({ ...fadeChoice, color: event.currentTarget.value })}>
                <option value="#000000">黑色</option>
                <option value="#ffffff">白色</option>
              </select>
            </label>
          )}
        </div>
        {fade && <p className="field__hint">
          {showsFade ? '按「播放」可以看到效果' : '完成後才看得到效果'}{wantsAudio ? '，聲音會一起淡入淡出。' : '。'}{arrangement.times > 1 && '重複播放時，每一次都會淡入淡出。'}{fade.inSec + fade.outSec > outputSec * scale / arrangement.times && '影片比淡入加淡出還短，時間會自動縮短。'}
        </p>}
      </Fold>
    ),
    meta && encodesVideo && !noPicture && (
      <Fold key="volume" title="音量" {...videoSound.folds.volume}>
        <VideoVolumeFields videoSound={videoSound} disabled={busy} />
      </Fold>
    ),
    meta && encodesVideo && !noPicture && (
      <Fold key="denoise" title="去除雜音" {...videoSound.folds.denoise}>
        <VideoVoiceField kind="denoise" videoSound={videoSound} disabled={busy} />
      </Fold>
    ),
    meta && encodesVideo && !noPicture && (
      <Fold key="sides" title="聲道" {...videoSound.folds.sides}>
        <VideoVoiceField kind="sides" videoSound={videoSound} disabled={busy} />
      </Fold>
    ),
    meta && encodesVideo && !noPicture && (
      <Fold key="voice" title="變聲" {...videoSound.folds.voice}>
        <VideoVoiceField kind="voice" videoSound={videoSound} disabled={busy} />
      </Fold>
    ),
    meta && encodesVideo && !noPicture && (
      <Fold key="space" title="回音與殘響" {...videoSound.folds.space}>
        <VideoVoiceField kind="space" videoSound={videoSound} disabled={busy} />
      </Fold>
    ),
    meta && encodesVideo && !noPicture && (
      <Fold key="music" title="配樂" {...videoSound.folds.music}>
        <VideoSongFields videoSound={videoSound} disabled={busy} />
      </Fold>
    ),
    meta && encodesVideo && !noPicture && (
      <Fold key="output" title={part === 'format' ? '畫質與大小' : compressing ? '輸出格式與解析度' : '輸出格式與畫質'} value={outputSummary}>
        {part !== 'format' && <div className="controls-grid">{formatField}</div>}
        {!compressing && compressionFields}
        <div className="controls-grid">{sizeFields}</div>
      </Fold>
    ),
    meta && mode === 'to-gif' && !noPicture && (
      <Fold key="output" title="格式、尺寸與速度" value={`${movingName} · ${gifMaxWidth} px · ${gifFps} fps · ${speedLabel}`}>
        <div className="controls-grid">
          <label className="field">
            <span className="field__label">格式</span>
            <select className="field__input" value={movingTarget} onChange={(event) => setMovingTarget(event.currentTarget.value as 'gif' | 'webp')}>
              <option value="gif">GIF（到處都能播）</option>
              <option value="webp" disabled={noWebp}>WebP（顏色完整，檔案較小）</option>
            </select>
            {noWebp && <span className="field__hint">這個瀏覽器不能存 WebP，請改用 Chrome、Edge 或 Firefox</span>}
          </label>
          <div className="field">
            <label htmlFor="gif-max-width" className="field__label">
              最大寬度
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
              影格率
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
        </div>
        {paceFields}
      </Fold>
    ),
  ];
  return (
    <>
      <Hero tool="video" mode={mode} menu="換成其他影片功能" busy={busy}>先選要做的事，再加入影片。</Hero>

      <FilePicker what="影片" accept={VIDEO_INPUT_ACCEPT} formats="MP4、MOV、WebM、MKV、TS、MTS、OGV、3GP、M4V、AVI"
        limits="實際能開啟的格式依瀏覽器而定" inputId="video-file-picker" disabled={busy} current={file?.name}
        onFiles={([selected]) => handleSelectFile(selected)} />

      {mode === 'transcode' && !file && (
        <p className="field__hint video-tip">有很多部影片要用同樣的設定？用 <a href="#video-batch">批次處理影片</a> 一次做完。</p>
      )}

      {file && mode !== 'edit' && mode !== 'to-gif' && <section className="panel controls" aria-label="影片處理設定">
        {mode === 'transcode' && (compressing ? compressionFields : <div className="controls-grid">{formatField}</div>)}

        {mode === 'extract-audio' && (
          <div className="controls-grid">
            <AudioFormatFields id="video-audio-format" formatId={audioFormat.id} bitrate={audioBitrate} supported={audioFormats} disabled={busy}
              onChange={(next) => {
                if (next.formatId) setAudioFormatId(next.formatId);
                if (next.bitrate) setAudioBitrate(next.bitrate);
              }} />
          </div>
        )}

        {mode === 'snapshot' && (
          <div className="controls-grid">
            <div className="field">
              <label htmlFor="snapshot-format" className="field__label">
                輸出格式
              </label>
              <select
                id="snapshot-format"
                className="field__input"
                value={snapshotFormat}
                onChange={(e) => setSnapshotFormat(e.target.value as SnapshotFormat)}
              >
                <option value="image/webp" disabled={unsupported.includes('image/webp')}>WebP（檔案小）</option>
                <option value="image/png">PNG（無損）</option>
                <option value="image/jpeg">JPEG（相容性最高）</option>
              </select>
              {unsupported.includes('image/webp') && <span className="field__hint">這個瀏覽器無法輸出 WebP</span>}
            </div>
          </div>
        )}
      </section>}

      {problem && (
        <div className="alert alert--error" role="alert">
          {problem.message}
        </div>
      )}

      {file && videoUrl && (
        <section className="panel video-stage" aria-label="影片預覽與執行">
          <VideoPreview url={videoUrl} player={videoRef} size={meta && meta.width > 0 ? meta : null} durationSec={meta?.duration ?? 0}
            {...turn} hidden={problem !== null && mode !== 'extract-audio'}
            area={showsPicture ? padded : null}
            backdrop={showsPicture && meta && padded && backdrop && (
              <VideoBackdropPreview backdrop={backdrop} area={padded} color={color} redactions={redactions} source={meta} transform={transform} player={videoRef} />
            )}
            room={showsPicture && (cropBox !== null || (redactOpen && redactions.length > 0))} pinned={showsPicture && (colorOpen || showsFade || color !== null || videoMark.on || gauge !== null || videoSubtitles.current !== undefined || redactions.length > 0)}
            onLoad={(video) => void (video.videoWidth === 0 ? explainNoPicture(file) : applyPlayerMeta(file, video))}
            onError={() => void explainNoPicture(file)}>
            {showsPicture && meta && (cropBox || color || showsFade || videoMark.on || gauge || videoSubtitles.current || redactions.length > 0) ? (
              <>
                {color && <VideoColorPreview color={color} source={meta} transform={transform} player={videoRef} />}
                {cropBox && <CropShade frame={frame} crop={cropBox} />}
                {cropBox && <CropBox frame={frame} crop={cropBox} onChange={setCrop} />}
                {redactions.length > 0 && <VideoRedactPreview videoRedact={videoRedact} color={color} source={meta} transform={transform} player={videoRef} editing={redactOpen} />}
                {videoMark.on && <VideoMarkPreview videoMark={videoMark} area={crop ?? { x: 0, y: 0, ...frame }} frame={frame} player={videoRef} editing={markOpen && !busy} />}
                {subtitles && <SubtitlePreview subtitles={subtitles} area={crop ?? { x: 0, y: 0, ...frame }} frame={frame} player={videoRef} />}
                {gauge && <VideoGaugePreview choice={videoGauge.choice} area={crop ?? { x: 0, y: 0, ...frame }} frame={frame} timeline={timeline} speed={speed} player={videoRef} />}
                {showsFade && <VideoFadePreview fade={fade} area={crop ?? { x: 0, y: 0, ...frame }} frame={frame} timeline={timeline} speed={speed} player={videoRef} />}
              </>
            ) : null}
          </VideoPreview>

          <FoldStack part={part} others={{ trim: '剪輯', crop: '畫面', subtitles: '字幕', ...(mode === 'extract-audio' && { denoise: '雜音' }), volume: '音量' }}>{folds}</FoldStack>

          {result && (
            <div className="video-result" aria-live="polite">
              <div className="video-result__info">
                <strong>{result.fileName}</strong>
                <span className="muted">
                  {result.mimeType.startsWith('video/') && file ? `${formatBytes(file.size)} → ` : ''}
                  {formatBytes(result.byteLength)}
                  {savings && result.mimeType.startsWith('video/') ? `（${savings.label}）` : ''}
                  {result.outputWidth && result.outputHeight ? ` · ${result.outputWidth} × ${result.outputHeight}` : ''}
                </span>
                {result.overTarget && (
                  <span className="muted">已經用最低畫質，仍然超過上限：可以剪短片段、提高上限，或改選 WebM · VP9。</span>
                )}
                {mode === 'transcode' && compressionMode !== 'source' && !result.overTarget && savings?.larger && result.mimeType.startsWith('video/') && (
                  <span className="muted">比原檔大：可以把目標調小、降低解析度，或改選 WebM · VP9。</span>
                )}
              </div>

              {result.mimeType.startsWith('video/') && (
                <video src={result.url} controls playsInline className="video-result__video" />
              )}
              {result.mimeType.startsWith('audio/') && (
                <audio src={result.url} controls className="video-result__audio" />
              )}
              {result.mimeType.startsWith('image/') && (
                <img src={result.url} alt="完成的圖片" className="video-result__thumb" />
              )}
            </div>
          )}
        </section>
      )}

      {file && (
        <ActionBar error={error ?? cutProblem ?? speedProblem ?? sizeProblem ?? arrangeProblem} progress={busy ? progress : null} status={
          <>
            <strong>{busy ? `${STAGE_LABELS[stage]}${stage === 'sampling' ? '' : ` ${progress}%`}` : outdated ? '設定已改，下載的是先前的結果' : result ? (result.overTarget ? '完成，但超過上限' : '完成') : file.name}</strong>
            <span className="muted">{busy ? file.name : markMissing || (result ? resultSummary : fileSummary)}</span>
          </>
        }>
          <button type="button" className={`btn ${result && !outdated ? 'btn--secondary' : 'btn--primary'}`} disabled={busy || action.blocked || videoRedact.following !== null} onClick={action.start}>
            {busy ? '處理中…' : action.label}
          </button>
          {busy && <button type="button" className="btn btn--secondary" onClick={() => abortRef.current?.()}>取消</button>}
          {result && <ContinueButton onUse={(deliver) => deliver(new File([result.blob], result.fileName, { type: result.blob.type }))} />}
          {result && <a href={result.url} download={result.fileName} className={`btn ${outdated ? 'btn--secondary' : 'btn--primary'}`}>下載 {resultFormat}</a>}
        </ActionBar>
      )}
    </>
  );
}
