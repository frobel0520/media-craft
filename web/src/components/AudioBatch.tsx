import { useContext, useState } from 'react';
import { AUDIO_FORMATS, AUDIO_INPUT_ACCEPT, type AudioFormatId } from '../lib/audio-format';
import { AUDIO_MERGE_MAX_OUTPUT_BYTES, planAudioMerge, type AudioInfo } from '../lib/audio-merge-plan';
import type { DenoiseLevel } from '../lib/denoise';
import { formatBytes } from '../lib/format';
import { AudioFormatFields, DenoiseField, useAudioFormats, VolumeField, type VolumeChoice } from './AudioFormatFields';
import { FilePicker } from './FilePicker';
import { Hero } from './Hero';
import { MediaBatchQueue } from './MediaBatchQueue';
import { ModuleIcon } from './ModuleIcon';
import { CurrentEntry, useEntry, usePresets } from './ToolPane';
import { BATCH_MAX_FILES, useMediaBatch } from './useMediaBatch';

/** 多段音訊套用同一組設定，依序轉檔。 */
export default function AudioBatch() {
  /** `formatId` 是 null 時由瀏覽器支援的格式決定。 */
  const [settings, setSettings] = useState<{ formatId: AudioFormatId | null; bitrate: number; keepTags: boolean; volume: VolumeChoice; denoise: DenoiseLevel | null }>({
    formatId: null, bitrate: 128_000, keepTags: true, volume: 'original', denoise: null,
  });
  const supported = useAudioFormats();
  const unsupported = typeof AudioDecoder === 'undefined';
  const { bitrate, keepTags, volume, denoise } = settings;
  const formatId = settings.formatId ?? (supported.has('m4a') ? 'm4a' : 'wav');
  const { extension, mimeType } = AUDIO_FORMATS.find(({ id }) => id === formatId)!;
  const compressed = formatId !== 'wav';

  const batch = useMediaBatch<AudioInfo>({
    settingsKey: JSON.stringify([formatId, compressed && bitrate, compressed && keepTags, volume, denoise]), unit: '段', what: '音訊', zipName: 'media-craft-audio.zip',
    inspect: (file) => import('../lib/audio-merge').then(({ inspectAudio }) => inspectAudio(file)),
    unreadable: '無法讀取，檔案可能損壞，或這個瀏覽器不支援它的格式',
    problemOf: (_file, info) => {
      const { estimatedBytes } = planAudioMerge([info], 0, formatId, bitrate);
      return estimatedBytes > AUDIO_MERGE_MAX_OUTPUT_BYTES ? `轉好約 ${formatBytes(estimatedBytes)}，瀏覽器放不下，請改用 M4A 或 Opus` : '';
    },
    process: async (file, info, job) => {
      const { sampleRate, channels } = planAudioMerge([info], 0, formatId, bitrate);
      const { mergeAudio } = await import('../lib/audio-merge');
      const converted = await mergeAudio({ clips: [{ file, info }], gapSec: 0, format: formatId, bitrate, sampleRate, channels, keepTags, denoise, loudness: typeof volume === 'number' ? volume : null, ...job });
      if (!converted) return null;
      return { blob: new Blob([converted], { type: mimeType }), fileName: `${file.name.replace(/\.[^.]+$/, '') || 'audio'}.${extension}`, byteLength: converted.byteLength, mimeType };
    },
  });
  const { busy, entries } = batch;
  const volumeFirst = useContext(CurrentEntry)?.part === 'volume';

  useEntry(busy, usePresets({ loudness: (on) => change({ volume: on ? -16 : 'original' }) }, entries.length > 0));

  function change(patch: Partial<typeof settings>) {
    setSettings((current) => ({ ...current, ...patch }));
    batch.clearMessages();
  }

  const volumeField = <VolumeField key="volume" value={volume} disabled={busy} hint="每一段會一樣大聲，太大聲的瞬間會自動壓低。" onChange={(next) => change({ volume: next })} />;

  return (
    <>
      <Hero tool="audio-batch">多段錄音或音樂用同一組設定，一次轉檔或壓縮。依序處理，其中一段失敗也不影響其他段。</Hero>
      {unsupported && <p role="alert" className="alert alert--error">這個瀏覽器無法轉換音訊，請更新瀏覽器，或改用電腦版的 Chrome 或 Edge。</p>}
      <FilePicker what="音訊" accept={AUDIO_INPUT_ACCEPT} formats="MP3、WAV、M4A、OGG、FLAC 等瀏覽器能播放的格式" multiple
        limits={`最多 ${BATCH_MAX_FILES} 段`} disabled={busy || unsupported}
        current={entries.length ? `已加入 ${entries.length} 段音訊` : undefined} onFiles={(files) => void batch.addFiles(files)} />
      {entries.length > 0 && <section className="panel controls" aria-label="套用到每一段的設定">
        <div className="controls-grid">
          {volumeFirst && volumeField}
          <AudioFormatFields id="audio-batch-format" formatId={formatId} bitrate={bitrate} supported={supported} disabled={busy} onChange={change} />
          <DenoiseField value={denoise} disabled={busy} onChange={(next) => change({ denoise: next })} />
          {!volumeFirst && volumeField}
        </div>
        {compressed && (
          <label className="checkbox-row">
            <input type="checkbox" checked={keepTags} disabled={busy} onChange={(event) => change({ keepTags: event.currentTarget.checked })} />
            保留歌名、演出者、專輯與封面
          </label>
        )}
        <p className="field__hint video-tip">要剪片段或變速，請用 <a href="#audio">音訊工具</a>，一次處理一段。</p>
      </section>}
      <MediaBatchQueue<AudioInfo> batch={batch} notReady={unsupported} comparesSize thumbnail={() => <ModuleIcon id="audio" />} />
    </>
  );
}
