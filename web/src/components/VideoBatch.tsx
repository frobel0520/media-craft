import { useContext, useEffect, useRef, useState } from 'react';
import { fitBitrate, usualFormat } from '../lib/audio-format';
import { describeBatchProblem, processBatchVideo, settingsKey, type BatchSettings } from '../lib/video-batch';
import {
  COMPRESSION_PERCENT_PRESETS, detectFastFormats, getDefaultSupportedFormat, MAX_SOUND_SPEED, pickVideoFormatMime, TARGET_MB_PRESETS,
  VIDEO_FPS_PRESETS, VIDEO_INPUT_ACCEPT, VIDEO_OUTPUT_FORMATS, VIDEO_RES_PRESETS, VIDEO_SPEED_PRESETS, type VideoOutputFormatId,
} from '../lib/video-compress';
import { describeVideoProblem, type VideoInfo } from '../lib/video-problem';
import type { SizeStage } from '../lib/video-target';
import { AudioFormatFields, DenoiseField, useAudioFormats, VolumeField } from './AudioFormatFields';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { MediaBatchQueue } from './MediaBatchQueue';
import { ModeSwitch } from './ModeSwitch';
import { NumberField } from './NumberField';
import { LazyThumbnail } from './SortableCards';
import { CurrentEntry, useEntry, usePresets } from './ToolPane';
import { BATCH_MAX_FILES, useMediaBatch, type BatchEntry } from './useMediaBatch';

const KINDS = [
  { id: 'video', title: '壓縮與轉檔', desc: '縮小檔案、轉換格式' },
  { id: 'audio', title: '取出音訊', desc: '存成 MP3、M4A 或無損 WAV' },
] as const;

const COMPRESSIONS: ReadonlyArray<{ id: BatchSettings['compression']; label: string }> = [
  { id: 'percent', label: '依原檔比例' },
  { id: 'size', label: '每部不超過指定大小' },
  { id: 'source', label: '原畫質' },
];

/** 選了壓縮方式之後，解析度與影格率一起換成適合的值，和「影片工具」相同。 */
const PICTURE_DEFAULTS: Record<BatchSettings['compression'], Pick<BatchSettings, 'maxWidth' | 'fps'>> = {
  percent: { maxWidth: 1280, fps: 30 }, size: { maxWidth: 0, fps: 0 }, source: { maxWidth: 0, fps: 0 },
};

const STAGES: Record<SizeStage, string> = { encoding: '', sampling: '正在決定畫質', retrying: '超過上限，降低畫質重做' };

interface VideoBatchProps {
  wasmReady: boolean;
  encodeWav: (pcm: ArrayBuffer, sampleRate: number, channels: number) => Promise<ArrayBuffer>;
}

/** 多部影片套用同一組設定，依序處理。 */
export default function VideoBatch({ wasmReady, encodeWav }: VideoBatchProps) {
  const [settings, setSettings] = useState<Omit<BatchSettings, 'audioFormatId'> & { audioFormatId: BatchSettings['audioFormatId'] | null }>(() => ({
    kind: 'video', compression: 'percent', targetPercent: 60, targetMb: 25, formatId: getDefaultSupportedFormat(), ...PICTURE_DEFAULTS.percent,
    speed: 1, keepAudio: true, audioFormatId: null, audioBitrate: 128_000, loudness: null, denoise: null,
  }));
  /** 還在偵測時是 null。 */
  const [fastFormats, setFastFormats] = useState<ReadonlySet<VideoOutputFormatId> | null>(null);
  const audioFormats = useAudioFormats();
  const thumbnails = useRef(new Map<File, string>());

  const audioFormatId = settings.audioFormatId ?? usualFormat(audioFormats);
  const applied: BatchSettings = { ...settings, audioFormatId, audioBitrate: fitBitrate(audioFormatId, settings.audioBitrate) };
  const recordsLive = applied.kind === 'video' && fastFormats !== null && !fastFormats.has(applied.formatId);
  const timelapse = settings.speed > MAX_SOUND_SPEED;
  const batch = useMediaBatch<VideoInfo>({
    settingsKey: settingsKey(applied), unit: '部', what: '影片', zipName: applied.kind === 'audio' ? 'media-craft-audio.zip' : 'media-craft-videos.zip',
    inspect: (file) => import('../lib/video-fast').then(({ inspectVideo }) => inspectVideo(file)),
    unreadable: describeVideoProblem(null).message,
    problemOf: (file, info) => (recordsLive && timelapse
      ? '這個瀏覽器用這個格式不能加快超過 2 倍，請改選其他輸出格式' : describeBatchProblem(file, info, applied)),
    process: (file, info, job) => processBatchVideo(file, info, applied, { ...job, fastFormats: fastFormats!, encodeWav, onStage: (stage) => job.onStage(STAGES[stage]) }),
  });
  const { busy, entries } = batch;

  const volumeFirst = useContext(CurrentEntry)?.part === 'volume';
  const press = (compression: BatchSettings['compression']) => change({ compression, ...PICTURE_DEFAULTS[compression] });
  const applyPreset = usePresets({
    compress: () => press('percent'),
    loudness: (on) => {
      press(on ? 'source' : 'percent');
      change({ loudness: on ? -14 : null });
    },
  }, entries.length > 0);
  useEntry(busy, (entry) => {
    change({ kind: KINDS.find(({ id }) => id === entry.mode)?.id ?? 'video' });
    applyPreset(entry);
  });

  useEffect(() => {
    void detectFastFormats().then((formats) => {
      setFastFormats(formats);
      const usable = VIDEO_OUTPUT_FORMATS.find(({ id }) => formats.has(id));
      // 邊播邊錄要花和影片一樣長的時間，一次處理多部時優先選能直接轉檔的格式。
      if (usable) setSettings((current) => (formats.has(current.formatId) ? current : { ...current, formatId: usable.id }));
    });
  }, []);
  useEffect(() => () => {
    for (const url of thumbnails.current.values()) URL.revokeObjectURL(url);
    thumbnails.current.clear();
  }, []);

  function change(patch: Partial<BatchSettings>) {
    setSettings((current) => ({ ...current, ...patch }));
    batch.clearMessages();
  }

  async function thumbnail({ file }: BatchEntry<VideoInfo>, isWanted: () => boolean) {
    const made = thumbnails.current.get(file);
    if (made) return made;
    const url = await import('../lib/video-merge').then(({ videoThumbnail }) => videoThumbnail(file, null, isWanted));
    if (url) thumbnails.current.set(file, url);
    return url;
  }

  const silent = applied.kind === 'video' && (!settings.keepAudio || timelapse);
  const volumeField = (
    <VolumeField key="volume" value={settings.loudness ?? 'original'} disabled={busy || silent} hint="每一部會一樣大聲，太大聲的瞬間會自動壓低。"
      onChange={(value) => change({ loudness: typeof value === 'number' ? value : null })} />
  );
  const soundFields = (
    <>
      <DenoiseField value={settings.denoise} disabled={busy} onChange={(denoise) => change({ denoise })} />
      {!volumeFirst && volumeField}
    </>
  );
  const moreSummary = [
    VIDEO_RES_PRESETS.find(({ value }) => value === settings.maxWidth)!.label.replace(/（.*/, ''),
    settings.fps ? `${settings.fps} fps` : '原影格率',
    settings.speed === 1 ? '原速' : `${settings.speed}x`,
    silent ? '沒有聲音' : [settings.denoise && '去除雜音', settings.loudness !== null && '統一音量'].filter(Boolean).join('、'),
  ].filter(Boolean).join(' · ');

  return (
    <>
      <Hero tool="video-batch">多部影片套用同一組設定，一次壓縮、轉檔或取出音訊。依序處理，其中一部失敗也不影響其他部。</Hero>
      <FilePicker what="影片" accept={VIDEO_INPUT_ACCEPT} formats="MP4、MOV、WebM、MKV、MTS 等瀏覽器能播放的影片" multiple
        limits={`最多 ${BATCH_MAX_FILES} 部`} disabled={busy}
        current={entries.length ? `已加入 ${entries.length} 部影片` : undefined} onFiles={(files) => void batch.addFiles(files)} />

      {entries.length > 0 && <section className="panel controls" aria-label="套用到每一部的設定">
        <ModeSwitch label="要做什麼" modes={KINDS} value={settings.kind} disabled={busy} onChange={(kind) => change({ kind })} />
        {settings.kind === 'audio' ? (
          <div className="controls-grid">
            {volumeFirst && volumeField}
            <AudioFormatFields id="batch-audio-format" formatId={applied.audioFormatId} bitrate={applied.audioBitrate} supported={audioFormats} disabled={busy}
              onChange={({ formatId, bitrate }) => change({ ...(formatId && { audioFormatId: formatId }), ...(bitrate && { audioBitrate: bitrate }) })} />
            {soundFields}
          </div>
        ) : (
          <fieldset className="batch-fields" disabled={busy}>
            <div className="controls-grid">
              {volumeFirst && volumeField}
              <label className="field">
                <span className="field__label">壓縮方式</span>
                <select className="field__input" value={settings.compression} onChange={(event) => press(event.currentTarget.value as BatchSettings['compression'])}>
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
                  {timelapse && <span className="field__hint">不保留原本的聲音</span>}
                </label>
                {!silent && soundFields}
              </div>
              <label className="checkbox-row">
                <input type="checkbox" checked={settings.keepAudio && !timelapse} disabled={timelapse} onChange={(event) => change({ keepAudio: event.currentTarget.checked })} />
                保留聲音
              </label>
            </Fold>
          </fieldset>
        )}
        <p className="field__hint video-tip">要剪片段、裁切、加字幕或配樂，請用 <a href="#video">影片工具</a>，一次處理一部。</p>
      </section>}

      <MediaBatchQueue<VideoInfo> batch={batch} comparesSize={applied.kind === 'video'}
        notReady={fastFormats === null || (applied.kind === 'audio' && applied.audioFormatId === 'wav' && !wasmReady)}
        describe={({ width, height }) => (width > 0 ? `${width} × ${height}` : '')}
        thumbnail={(entry) => entry.info.decodable && <LazyThumbnail name={entry.file.name} load={(isWanted) => thumbnail(entry, isWanted)} />} />
    </>
  );
}
