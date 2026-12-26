import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AUDIO_FORMATS, AUDIO_INPUT_ACCEPT, estimateAudioBytes, fitBitrate, usualFormat, type AudioFormatId } from '../lib/audio-format';
import { AUDIO_MERGE_MAX_OUTPUT_BYTES, type AudioInfo } from '../lib/audio-merge-plan';
import type { Heard } from '../lib/audio-mix';
import { DUCK_LEVELS, findSpeech, MIX_PADS, musicLevels, placeOf, VOICE_MAX_BYTES, VOICE_MAX_SEC, type DuckLevel } from '../lib/audio-mix-plan';
import type { DenoiseLevel } from '../lib/denoise';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { STEPS_PER_SEC } from '../lib/loudness';
import { MixPlayer, mixSeconds, type MixSound } from '../lib/mix-player';
import { MUSIC_RATE } from '../lib/music-track';
import { saveFile, type Deliver } from '../lib/save-file';
import { formatDuration } from '../lib/video-compress';
import { waveformPath } from '../lib/waveform';
import { ActionBar } from './ActionBar';
import { AudioFormatFields, DenoiseField, useAudioFormats, VolumeField, type VolumeChoice } from './AudioFormatFields';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { SecondsField } from './SecondsField';
import { ToolActive } from './ToolPane';
import { useVideoMusic } from './VideoMusicFields';

type Voice = { file: File; info: AudioInfo; url: string; heard: Heard; speech: Uint8Array };
/** `formatId` 是 null 時由瀏覽器支援的格式決定。 */
type Options = {
  duck: DuckLevel; leadSec: number; tailSec: number; formatId: AudioFormatId | null; bitrate: number; volume: VolumeChoice; denoise: DenoiseLevel | null;
};

const BARS = 400;
const padLabel = (seconds: number) => (seconds ? `${seconds} 秒` : '不用');

/** 每一根長條裡最大的音量；`peakAt` 是第幾個 20 毫秒的最大音量。 */
function barsOf(steps: number, peakAt: (step: number) => number): Float32Array {
  const bars = new Float32Array(BARS);
  for (let step = 0; step < steps; step++) {
    const bar = Math.min(BARS - 1, Math.floor((step / steps) * BARS));
    bars[bar] = Math.max(bars[bar]!, peakAt(step));
  }
  return bars;
}

/** 說話的錄音疊上配樂，說話時音樂自動變小聲。 */
export default function AudioMix() {
  const active = useContext(ToolActive);
  const [voice, setVoice] = useState<Voice | null>(null);
  const [options, setOptions] = useState<Options>({
    duck: 'normal', leadSec: 3, tailSec: 3, formatId: null, bitrate: 128_000, volume: 'original', denoise: null,
  });
  const music = useVideoMusic(50);
  const [heardMusic, setHeardMusic] = useState<{ song: number; heard: Heard } | null>(null);
  const supported = useAudioFormats();
  const [reading, setReading] = useState<number | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  /** 試聽到第幾秒。 */
  const [seconds, setSeconds] = useState(0);
  const player = useRef<MixPlayer | null>(null);
  const musicInput = useRef<HTMLInputElement>(null);
  /** 取消或離開後，先前的工作就不能再更新畫面。 */
  const run = useRef(0);
  const abort = useRef<(() => void) | null>(null);
  const busy = reading !== null || progress !== null;
  const voiceUrl = voice?.url;
  const { song, settings } = music;

  function stopPlaying() {
    player.current?.close();
    player.current = null;
    setPlaying(false);
  }

  useEffect(() => () => {
    run.current++;
    abort.current?.();
    player.current?.close();
  }, []);
  useEffect(() => {
    if (!active) stopPlaying();
  }, [active]);
  useEffect(() => () => {
    if (voiceUrl) URL.revokeObjectURL(voiceUrl);
  }, [voiceUrl]);
  useEffect(() => {
    if (!song) return stopPlaying();
    let stopped = false;
    void import('../lib/audio-mix').then(({ hearMusic }) => !stopped && setHeardMusic({ song: song.id, heard: hearMusic(song.buffer) }));
    return () => { stopped = true; };
  }, [song]);

  const { duck, leadSec, tailSec, denoise } = options;
  const loudness = typeof options.volume === 'number' ? options.volume : null;
  const heard = song && heardMusic?.song === song.id ? heardMusic.heard : null;
  const levels = useMemo(() => voice && heard && musicLevels({
    speech: voice.speech, voiceLoudness: loudness ?? voice.heard.loudness, musicLoudness: heard.loudness, volume: settings.volume / 100, duck, leadSec, tailSec,
  }), [voice, heard, loudness, settings.volume, duck, leadSec, tailSec]);
  const measured = voice?.heard.loudness ?? null;
  const voiceGain = loudness === null || measured === null ? 1 : 10 ** ((loudness - measured) / 20);
  const sound = useMemo<MixSound | null>(() => (voice && song && levels ? {
    music: song.buffer, startSec: settings.startSec, loop: settings.loop, levels, voiceGain, voiceSec: voice.info.durationSec, leadSec, tailSec,
  } : null), [voice, song, settings.startSec, settings.loop, levels, voiceGain, leadSec, tailSec]);
  const total = voice ? mixSeconds({ voiceSec: voice.info.durationSec, leadSec, tailSec }) : 0;

  useEffect(() => {
    if (sound) player.current?.change(sound);
  }, [sound]);

  const paths = useMemo(() => {
    if (!voice || !levels || !heard || !song) return null;
    const steps = levels.length - 1;
    const lead = Math.round(leadSec * STEPS_PER_SEC);
    const [length, first] = [heard.peaks.length, Math.round(settings.startSec * STEPS_PER_SEC)];
    const lanes = [
      barsOf(steps, (step) => voice.heard.peaks[step - lead] ?? 0),
      barsOf(steps, (step) => {
        const place = placeOf(step, length, first, settings.loop);
        return place === null ? 0 : ((heard.peaks[place] ?? 0) * levels[step]!) / voiceGain;
      }),
    ];
    // 兩列用同樣的比例，才看得出誰比較大聲。
    const top = Math.max(0.01, ...lanes.map((bars) => Math.max(...bars))) * 1.1;
    return lanes.map((bars) => waveformPath(bars.map((bar) => bar / top)));
  }, [voice, levels, heard, song, leadSec, settings.startSec, settings.loop, voiceGain]);

  const unsupported = typeof AudioDecoder === 'undefined';
  const formatId = options.formatId ?? usualFormat(supported);
  const bitrate = fitBitrate(formatId, options.bitrate);
  const format = AUDIO_FORMATS.find(({ id }) => id === formatId)!;
  const estimated = estimateAudioBytes(formatId, total, bitrate, { sampleRate: MUSIC_RATE, channels: 2 });
  const tooLarge = estimated > AUDIO_MERGE_MAX_OUTPUT_BYTES;

  function change(patch: Partial<Options>) {
    setOptions((current) => ({ ...current, ...patch }));
    setMessage('');
    setError('');
  }

  async function openVoice(file: File) {
    const current = ++run.current;
    const controller = new AbortController();
    abort.current = () => controller.abort();
    stopPlaying();
    setError('');
    setMessage('');
    setReading(0);
    try {
      const [{ inspectAudio }, { hearVoice }] = await Promise.all([import('../lib/audio-merge'), import('../lib/audio-mix')]);
      const info = await inspectAudio(file);
      if (info.durationSec > VOICE_MAX_SEC) throw new Error(`錄音最長 ${VOICE_MAX_SEC / 3600} 小時，請先切成幾段`);
      const found = await hearVoice(file, info, (percent) => { if (run.current === current) setReading(percent); }, controller.signal);
      if (run.current !== current || !found) return;
      setVoice({ file, info, url: URL.createObjectURL(file), heard: found, speech: findSpeech(found) });
      setSeconds(0);
    } catch (failure) {
      if (run.current === current) setError(`${file.name}：${errorMessage(failure, '無法讀取，檔案可能損壞，或這個瀏覽器不支援它的格式')}`);
    } finally {
      if (run.current === current) setReading(null);
    }
  }

  function play(from: number) {
    if (!voice || !sound) return;
    setError('');
    player.current ??= new MixPlayer(voice.url, sound, {
      move: setSeconds,
      end: () => {
        stopPlaying();
        setSeconds(0);
      },
      fail: () => {
        stopPlaying();
        setError('無法試聽，請確認喇叭或耳機已接上。仍然可以直接下載。');
      },
    });
    player.current.play(from);
    setPlaying(true);
  }

  async function make(deliver: Deliver) {
    const current = ++run.current;
    stopPlaying();
    setError('');
    setMessage('');
    setProgress(0);
    try {
      const { mixAudio } = await import('../lib/audio-mix');
      const mixed = await mixAudio({
        voice: voice!, music: { buffer: song!.buffer, startSec: settings.startSec, loop: settings.loop, levels: levels! },
        leadSec, tailSec, format: formatId, bitrate, loudness, denoise,
        onProgress: (percent) => { if (run.current === current) setProgress(percent); },
        registerAbort: (stop) => { abort.current = stop; },
      });
      if (run.current !== current || !mixed) return;
      const file = new File([mixed], `${voice!.file.name.replace(/\.[^.]+$/, '') || 'audio'}-music.${format.extension}`, { type: format.mimeType });
      deliver(file);
      setMessage(`完成，${formatBytes(file.size)}`);
    } catch (failure) {
      if (run.current === current) setError(errorMessage(failure, '無法加上配樂，請重試，或改用其他輸出格式'));
    } finally {
      if (run.current === current) {
        abort.current = null;
        setProgress(null);
      }
    }
  }

  function cancel() {
    run.current++;
    abort.current?.();
    abort.current = null;
    setReading(null);
    setProgress(null);
    setMessage('已取消');
  }

  const quiet = voice && !voice.speech.includes(1);
  const lastStart = song ? Math.max(0, Math.floor((song.buffer.duration - 1) * 10) / 10) : 0;
  const status = reading !== null ? `正在聽錄音 ${reading}%`
    : progress !== null ? `處理中 ${progress}%`
      : message || (!song ? '請選取音樂' : `${formatDuration(total)}，約 ${formatBytes(estimated)}`);
  return (
    <>
      <Hero tool="audio-mix">說話的錄音加上配樂，說話時音樂會自動變小聲。可以邊聽邊調。</Hero>
      {unsupported && <p role="alert" className="alert alert--error">這個瀏覽器無法處理音訊，請更新瀏覽器，或改用電腦版的 Chrome 或 Edge。</p>}
      <FilePicker what="說話的錄音" accept={AUDIO_INPUT_ACCEPT} formats="MP3、WAV、M4A、OGG、FLAC 等" limits={`最大 500 MB、${VOICE_MAX_SEC / 3600} 小時`}
        maxBytes={VOICE_MAX_BYTES} disabled={busy || unsupported} current={voice ? `錄音：${voice.file.name}（${formatDuration(voice.info.durationSec)}）` : undefined}
        onFiles={([file]) => void openVoice(file!)} />
      <section className="panel slideshow" aria-label="配樂設定" aria-busy={busy} hidden={!voice}>
        {voice && <>
          {song && (
            <div className="mix-preview">
              <figure className="mix-lanes" aria-label="說話與音樂的音量">
                <div className="mix-lane">
                  <figcaption>說話</figcaption>
                  <svg viewBox={`0 -1 ${BARS} 2`} preserveAspectRatio="none" aria-hidden="true">{paths && <path d={paths[0]} />}</svg>
                </div>
                <div className="mix-lane mix-lane--music">
                  <figcaption>音樂</figcaption>
                  <svg viewBox={`0 -1 ${BARS} 2`} preserveAspectRatio="none" aria-hidden="true">{paths && <path d={paths[1]} />}</svg>
                </div>
                <div className="mix-lanes__head" style={{ left: `${(Math.min(seconds, total) / total) * 100}%` }} />
              </figure>
              <div className="mix-player">
                <button type="button" className="btn btn--secondary" disabled={busy || !sound}
                  onClick={() => (playing ? stopPlaying() : play(seconds >= total - 0.1 ? 0 : seconds))}>{playing ? '暫停' : '試聽'}</button>
                <input type="range" min={0} max={total} step={0.1} value={Math.min(seconds, total)} disabled={busy} aria-label="試聽位置"
                  aria-valuetext={formatDuration(seconds)} onChange={(event) => {
                    const next = event.currentTarget.valueAsNumber;
                    setSeconds(next);
                    if (playing) play(next);
                  }} />
                <span className="muted">{formatDuration(seconds)}／{formatDuration(total)}</span>
              </div>
            </div>
          )}
          <input ref={musicInput} type="file" hidden accept={AUDIO_INPUT_ACCEPT} aria-label="配樂檔案" onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            setMessage('');
            void music.choose(files);
          }} />
          <div className="music-file">
            <button type="button" className={`btn ${song ? 'btn--secondary' : 'btn--primary'}`} disabled={busy || music.loading} onClick={() => musicInput.current?.click()}>
              {song ? '更換' : '選取'}音樂
            </button>
            <p className="field__hint" role="status">
              {music.loading ? '正在讀取…' : song ? `${song.name} · ${formatDuration(song.buffer.duration)}` : 'MP3、WAV、M4A、OGG 等，最大 32 MB'}
            </p>
          </div>
          {music.error && <p role="alert" className="alert alert--error">{music.error}</p>}
          {song && <>
            {quiet && <p className="alert alert--note">這段錄音幾乎沒有聲音，請確認選對檔案。</p>}
            <div className="field-grid">
              <label className="field">
                <span className="field__label">音樂音量：{settings.volume}%</span>
                <input type="range" min={5} max={100} step={5} value={settings.volume} disabled={busy}
                  onChange={(event) => {
                    music.change({ volume: event.currentTarget.valueAsNumber });
                    setMessage('');
                  }} />
                <span className="field__hint">100% 和說話一樣大聲。</span>
              </label>
              <label className="field">
                <span className="field__label">說話時，音樂</span>
                <select className="field__input" value={duck} disabled={busy} onChange={(event) => change({ duck: event.currentTarget.value as DuckLevel })}>
                  {DUCK_LEVELS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
            </div>
            <Fold title="開頭與結尾" value={[leadSec && `先放 ${leadSec} 秒音樂`, tailSec && `說完再放 ${tailSec} 秒`].filter(Boolean).join(' · ') || '和說話同時開始與結束'}>
              <div className="field-grid">
                <label className="field">
                  <span className="field__label">說話前先放音樂</span>
                  <select className="field__input" value={leadSec} disabled={busy} onChange={(event) => change({ leadSec: Number(event.currentTarget.value) })}>
                    {MIX_PADS.map((value) => <option key={value} value={value}>{padLabel(value)}</option>)}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">說完再放音樂</span>
                  <select className="field__input" value={tailSec} disabled={busy} onChange={(event) => change({ tailSec: Number(event.currentTarget.value) })}>
                    {MIX_PADS.map((value) => <option key={value} value={value}>{padLabel(value)}</option>)}
                  </select>
                </label>
                <SecondsField className="field" label="從音樂的第幾秒開始" value={settings.startSec} min={0} max={lastStart} disabled={busy}
                  onChange={(startSec) => startSec !== null && music.change({ startSec })} />
              </div>
              <label className="checkbox-row">
                <input type="checkbox" checked={settings.loop} disabled={busy} onChange={(event) => music.change({ loop: event.currentTarget.checked })} />
                <span>音樂比較短時重複播放</span>
              </label>
              <p className="field__hint">音樂的開頭會淡入，結尾會淡出。</p>
            </Fold>
            <Fold title="格式、雜音與音量" value={[format.name, denoise && '去除雜音', loudness !== null && '統一音量'].filter(Boolean).join(' · ')}>
              <div className="field-grid">
                <AudioFormatFields id="audio-mix-format" formatId={formatId} bitrate={bitrate} supported={supported} disabled={busy} onChange={change} />
                <DenoiseField label="去除錄音的雜音" value={denoise} disabled={busy} onChange={(next) => change({ denoise: next })} />
                <VolumeField label="說話的音量" value={options.volume} disabled={busy} hint="太大聲的瞬間會自動壓低。" onChange={(volume) => change({ volume })} />
              </div>
              {denoise && <p className="field__hint">試聽時還沒去除雜音，下載的檔案才會。</p>}
            </Fold>
          </>}
        </>}
      </section>
      {voice || busy ? (
        <ActionBar progress={progress ?? reading} status={status} error={error
          || (tooLarge ? `預估 ${formatBytes(estimated)}，超過 ${formatBytes(AUDIO_MERGE_MAX_OUTPUT_BYTES)} 的上限，請改用 MP3 或 M4A。` : '')}>
          {busy ? <button type="button" className="btn btn--secondary" onClick={cancel}>取消</button>
            : song && <>
              <ContinueButton disabled={!sound || tooLarge} onUse={(deliver) => void make(deliver)} />
              <button type="button" className="btn btn--primary" disabled={!sound || tooLarge} onClick={() => void make(saveFile)}>下載 {format.name}</button>
            </>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
