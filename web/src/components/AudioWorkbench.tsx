import { useEffect, useRef, useState } from 'react';
import { NO_AUDIO_EFFECTS, createAudioClip, type AudioEffects } from '../lib/audio-clip';
import { WaveformSelector } from './WaveformSelector';

interface AudioWorkbenchProps {
  wasmReady: boolean;
  encodeWav: (pcm: ArrayBuffer, sampleRate: number, channels: number) => Promise<ArrayBuffer>;
}

interface Preview {
  url: string;
  name: string;
  seconds: number;
}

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
  const input = useRef<HTMLInputElement>(null);
  const revision = useRef(0);
  const [source, setSource] = useState<AudioBuffer | null>(null);
  const [sourceName, setSourceName] = useState('');
  const [start, setStart] = useState('0');
  const [end, setEnd] = useState('');
  const [effects, setEffects] = useState<AudioEffects>(NO_AUDIO_EFFECTS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);

  useEffect(() => () => { revision.current++; }, []);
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
      if (!file.size || file.size > 32 * 1024 * 1024) throw new Error('請選擇 32 MiB 以內的音訊');
      context = new AudioContext();
      const decoded = await context.decodeAudioData(await file.arrayBuffer());
      if (revision.current === current) {
        setSource(decoded);
        setStart('0');
        setEnd(String(decoded.duration));
      }
    } catch (failure) {
      if (revision.current === current) {
        setError(failure instanceof Error && failure.message.includes('32 MiB')
          ? failure.message : '無法解碼，請選擇瀏覽器支援的音訊格式');
      }
    } finally {
      if (context) await context.close();
      if (revision.current === current) setBusy(false);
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
      const wav = await encodeWav(clip.pcm, clip.sampleRate, clip.channels);
      if (revision.current === current) {
        setPreview({
          url: URL.createObjectURL(new Blob([wav], { type: 'audio/wav' })),
          name: sourceName.replace(/\.[^/.]+$/, '') + '-clip.wav',
          seconds: clip.frames / clip.sampleRate,
        });
      }
    } catch (failure) {
      if (revision.current === current) setError(failure instanceof Error ? failure.message : '無法匯出選取區間');
    } finally {
      if (revision.current === current) setBusy(false);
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

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">音訊片段剪輯</h1>
        <p className="hero__desc">在波形上拖曳選取區間，可加淡入淡出、調整音量或倒轉，試聽後匯出 WAV。</p>
      </section>
      <section className="panel" aria-label="音訊來源" aria-busy={busy}>
        <input ref={input} type="file" hidden accept="audio/*,.wav,.ogg,.m4a" onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void decode(file);
        }} />
        <button className="btn btn--primary" type="button" disabled={busy}
          onClick={() => input.current?.click()}>選擇音訊</button>
        <p role="status">{busy ? '正在處理…' : sourceName}</p>
        {error && <p role="alert" className="alert alert--error">{error}</p>}
      </section>
      {source && (
        <section className="panel controls" aria-label="選取音訊區間">
          <WaveformSelector
            source={source}
            start={readSeconds(start, 0)}
            end={readSeconds(end, source.duration)}
            disabled={busy}
            onChange={(from, to) => {
              setStart(from === 0 ? '0' : from.toFixed(3));
              setEnd(to >= source.duration ? String(source.duration) : to.toFixed(3));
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
          <button className="btn btn--primary" type="button" disabled={busy || !wasmReady}
            onClick={() => void preparePreview()}>產生試聽與 WAV</button>
          {preview && (
            <div>
              <p>片段長度 {preview.seconds.toFixed(3)} 秒</p>
              <audio controls preload="metadata" src={preview.url} aria-label="試聽選取區間" className="video-result__audio" />
              <p><a className="btn btn--secondary" href={preview.url} download={preview.name}>下載 WAV</a></p>
            </div>
          )}
        </section>
      )}
    </>
  );
}
