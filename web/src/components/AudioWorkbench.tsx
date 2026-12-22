import { useEffect, useRef, useState } from 'react';
import { NO_AUDIO_EFFECTS, createAudioClip, readWavPcm, type AudioClip, type AudioEffects } from '../lib/audio-clip';
import {
  AUDIO_BITRATES, AUDIO_FORMATS, estimateAudioBytes, findSupportedFormats, type AudioFormatId,
} from '../lib/audio-format';
import { formatBytes } from '../lib/format';
import { FilePicker } from './FilePicker';
import { WaveformSelector } from './WaveformSelector';

interface AudioWorkbenchProps {
  wasmReady: boolean;
  encodeWav: (pcm: ArrayBuffer, sampleRate: number, channels: number) => Promise<ArrayBuffer>;
}

interface Preview {
  url: string;
  name: string;
  format: string;
  bytes: number;
  seconds: number;
}

const MAX_FILE_BYTES = 32 * 1024 * 1024;

const FADE_CHOICES = [
  { value: 0, label: '無' },
  { value: 0.5, label: '0.5 秒' },
  { value: 1, label: '1 秒' },
  { value: 2, label: '2 秒' },
  { value: 5, label: '5 秒' },
];

/** 輸入框打到一半可能不是數字，波形上先用合理的位置顯示。 */
function readSeconds(text: string, fallback: number): number {
  const value = text.trim() ? Number(text) : Number.NaN;
  return Number.isFinite(value) ? value : fallback;
}

export function AudioWorkbench({ wasmReady, encodeWav }: AudioWorkbenchProps) {
  const revision = useRef(0);
  const [source, setSource] = useState<AudioBuffer | null>(null);
  const [sourceName, setSourceName] = useState('');
  const [start, setStart] = useState('0');
  const [end, setEnd] = useState('');
  const [effects, setEffects] = useState<AudioEffects>(NO_AUDIO_EFFECTS);
  const [formatId, setFormatId] = useState<AudioFormatId>('wav');
  const [bitrate, setBitrate] = useState<number>(128_000);
  const [supported, setSupported] = useState<ReadonlySet<AudioFormatId>>(() => new Set(['wav']));
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);

  useEffect(() => () => { revision.current++; }, []);
  useEffect(() => {
    let stopped = false;
    void findSupportedFormats().then((formats) => { if (!stopped) setSupported(formats); });
    return () => { stopped = true; };
  }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  async function decode(file: File): Promise<void> {
    const current = ++revision.current;
    setSourceName(file.name);
    setSource(null);
    setPreview(null);
    setError(null);
    setBusy(true);
    let context: AudioContext | undefined;
    try {
      context = new AudioContext();
      const decoded = await context.decodeAudioData(await file.arrayBuffer());
      if (revision.current === current) {
        setSource(decoded);
        setStart('0');
        setEnd(String(decoded.duration));
      }
    } catch {
      if (revision.current === current) setError('無法讀取這個音訊，檔案可能損壞，或這個瀏覽器不支援它的格式');
    } finally {
      if (context) await context.close();
      if (revision.current === current) setBusy(false);
    }
  }

  async function encode(clip: AudioClip, current: number): Promise<ArrayBuffer> {
    if (formatId === 'wav') return encodeWav(readWavPcm(clip), clip.sampleRate, clip.channels);
    try {
      // 壓縮格式的元件較大，用到時才載入。
      const { encodeCompressedAudio } = await import('../lib/audio-encode');
      return await encodeCompressedAudio(clip, formatId, bitrate, (percent) => {
        if (revision.current === current) setProgress(percent);
      });
    } catch {
      throw new Error(`無法輸出 ${format.name}，請改用其他格式再試一次`);
    }
  }

  async function preparePreview(): Promise<void> {
    if (!source) return;
    const current = ++revision.current;
    setBusy(true);
    setPreview(null);
    setError(null);
    try {
      const clip = createAudioClip(source, start, end, effects);
      const encoded = await encode(clip, current);
      if (revision.current === current) {
        setPreview({
          url: URL.createObjectURL(new Blob([encoded], { type: format.mimeType })),
          name: `${sourceName.replace(/\.[^/.]+$/, '')}-clip.${format.extension}`,
          format: format.name,
          bytes: encoded.byteLength,
          seconds: clip.frames / clip.sampleRate,
        });
      }
    } catch (failure) {
      if (revision.current === current) setError(failure instanceof Error ? failure.message : '無法匯出選取區間');
    } finally {
      if (revision.current === current) {
        setBusy(false);
        setProgress(null);
      }
    }
  }

  const clearResult = () => {
    setPreview(null);
    setError(null);
  };

  const changeEffects = (change: Partial<AudioEffects>) => {
    setEffects((prev) => ({ ...prev, ...change }));
    clearResult();
  };

  const format = AUDIO_FORMATS.find(({ id }) => id === formatId)!;
  const selected = source
    ? Math.max(0, Math.min(source.duration, readSeconds(end, source.duration)) - Math.max(0, readSeconds(start, 0)))
    : 0;
  const missing = AUDIO_FORMATS.filter(({ id }) => !supported.has(id)).map(({ name }) => name).join('、');

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">音訊剪輯</h1>
        <p className="hero__desc">在波形上拖曳選取區間，可加淡入淡出、調整音量或倒轉，試聽後存成 WAV、M4A 或 Opus。</p>
      </section>
      <FilePicker what="音訊" accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac" formats="MP3、WAV、M4A、OGG 等瀏覽器能播放的格式"
        limits="最大 32 MB" maxBytes={MAX_FILE_BYTES} disabled={busy} current={source ? sourceName : undefined}
        onFiles={([file]) => void decode(file)} />
      {busy && <p role="status">正在處理…{progress !== null && ` ${progress}%`}</p>}
      {error && <p role="alert" className="alert alert--error">{error}</p>}
      {source && (
        <section className="panel controls" aria-label="選取音訊區間">
          <WaveformSelector
            source={source}
            start={readSeconds(start, 0)}
            end={readSeconds(end, source.duration)}
            disabled={busy}
            onChange={(from, to) => {
              // 四捨五入可能超過音訊長度，超過時直接用原長度。
              const text = (seconds: number) => (Number(seconds.toFixed(3)) >= source.duration ? String(source.duration) : seconds.toFixed(3));
              setStart(from === 0 ? '0' : text(from));
              setEnd(text(to));
              clearResult();
            }}
          />
          <div className="controls-grid audio-options">
            <label className="field">
              <span className="field__label">開始秒數</span>
              <input className="field__input" type="number" min={0} max={source.duration} step="any" value={start} disabled={busy}
                onChange={(event) => { setStart(event.currentTarget.value); clearResult(); }} />
            </label>
            <label className="field">
              <span className="field__label">結束秒數</span>
              <input className="field__input" type="number" min={0} max={source.duration} step="any" value={end} disabled={busy}
                onChange={(event) => { setEnd(event.currentTarget.value); clearResult(); }} />
            </label>
            {([['淡入', 'fadeInSeconds'], ['淡出', 'fadeOutSeconds']] as const).map(([label, key]) => (
              <label className="field" key={key}>
                <span className="field__label">{label}</span>
                <select className="field__input" value={effects[key]} disabled={busy}
                  onChange={(event) => changeEffects({ [key]: Number(event.currentTarget.value) })}>
                  {FADE_CHOICES.map(({ value, label: text }) => <option key={value} value={value}>{text}</option>)}
                </select>
              </label>
            ))}
          </div>
          <div className="audio-toggles">
            <label className="checkbox-row">
              <input type="checkbox" checked={effects.normalize} disabled={busy}
                onChange={(event) => changeEffects({ normalize: event.currentTarget.checked })} />
              <span>調到適當音量（最大聲處為 -1 dB）</span>
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={effects.reverse} disabled={busy}
                onChange={(event) => changeEffects({ reverse: event.currentTarget.checked })} />
              <span>倒轉播放</span>
            </label>
          </div>
          <div className="controls-grid">
            <div className="field">
              <label htmlFor="audio-format" className="field__label">輸出格式</label>
              <select id="audio-format" className="field__input" value={formatId} disabled={busy}
                aria-describedby={missing ? 'audio-format-hint' : undefined}
                onChange={(event) => { setFormatId(event.currentTarget.value as AudioFormatId); clearResult(); }}>
                {AUDIO_FORMATS.map(({ id, label }) => (
                  <option key={id} value={id} disabled={!supported.has(id)}>{label}</option>
                ))}
              </select>
              {missing && <span id="audio-format-hint" className="field__hint">這個瀏覽器無法輸出 {missing}</span>}
            </div>
            {formatId !== 'wav' && (
              <label className="field">
                <span className="field__label">音質</span>
                <select className="field__input" value={bitrate} disabled={busy}
                  onChange={(event) => { setBitrate(Number(event.currentTarget.value)); clearResult(); }}>
                  {AUDIO_BITRATES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            )}
          </div>
          <div className="audio-export">
            <button className="btn btn--primary" type="button" disabled={busy || (formatId === 'wav' && !wasmReady)}
              onClick={() => void preparePreview()}>產生 {format.name} 並試聽</button>
            <span className="field__hint">預估檔案大小：約 {formatBytes(estimateAudioBytes(formatId, selected, bitrate, {
              sampleRate: source.sampleRate, channels: source.numberOfChannels,
            }))}</span>
          </div>
          {preview && (
            <div>
              <p>片段長度 {preview.seconds.toFixed(3)} 秒 · {formatBytes(preview.bytes)}</p>
              <audio controls preload="metadata" src={preview.url} aria-label="試聽選取區間" className="video-result__audio" />
              <p><a className="btn btn--secondary" href={preview.url} download={preview.name}>下載 {preview.format}</a></p>
            </div>
          )}
        </section>
      )}
    </>
  );
}
