import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { NO_AUDIO_EFFECTS, createAudioClip, joinSpans, readRange, readWavPcm, type AudioClip, type AudioEffects } from '../lib/audio-clip';
import { AUDIO_INPUT_ACCEPT, CLIP_FORMATS, estimateAudioBytes, fitBitrate, RINGTONE_KEEP_SEC, RINGTONE_MAX_SEC, suggestBitrate, suggestFormat, type ClipFormatId } from '../lib/audio-format';
import { arrangeSides, onlySide, SOUND_SIDES, type SoundSides } from '../lib/audio-sides';
import { addSpace, AUDIO_SPEEDS, changePieces, changeSound, changeTone, MAX_SEMITONES, peakOf, playPieces, reduceNoise, reduceVocals, soundPieces } from '../lib/audio-speed';
import { keptSpans, Timeline, type Span } from '../lib/cuts';
import { DENOISE_LEVELS, type DenoiseLevel } from '../lib/denoise';
import { FLAT, isFlat, LiveTone, toneGains, TONES, type Tone } from '../lib/equalizer';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { measureBuffer } from '../lib/silence';
import { DEFAULT_ECHO, LiveSpace, tailSeconds, type Space } from '../lib/space';
import { formatTime } from '../lib/waveform';
import { VOCAL_LEVELS, VocalReducer, vocalProblem, type VocalLevel } from '../lib/vocals';
import { isSameVoice, SAME_VOICE, type Voice } from '../lib/voice';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { AudioFormatFields, DenoiseField, SidesField, useAudioFormats, VolumeField } from './AudioFormatFields';
import { CutFields, CutList } from './CutFields';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { FoldStack } from './FoldStack';
import { Hero } from './Hero';
import { SilenceFields } from './SilenceFields';
import { ToneFields, toneText } from './ToneFields';
import { CurrentEntry, ToolActive, useEntry, usePresets } from './ToolPane';
import { SpaceFields, spaceText, VoiceFields, voiceText } from './VoiceFields';
import { WaveformSelector } from './WaveformSelector';

interface AudioWorkbenchProps {
  wasmReady: boolean;
  encodeWav: (pcm: ArrayBuffer, sampleRate: number, channels: number) => Promise<ArrayBuffer>;
}

interface Preview {
  url: string;
  file: File;
  format: string;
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

/** 顯示到千分之一秒，不留多餘的 0。 */
const secondsText = (seconds: number): string => String(Number(seconds.toFixed(3)));

/** 顯示的秒數四捨五入過，和整段長度只差一點時就當作剪到最後。 */
const isWholeEnd = (text: string, duration: number): boolean => Math.abs(readSeconds(text, 0) - duration) <= 0.001;

const PITCH_CHOICES = Array.from({ length: MAX_SEMITONES * 2 + 1 }, (_, index) => {
  const value = MAX_SEMITONES - index;
  const name = `${value > 0 ? '升' : '降'} ${Math.abs(value)} 個半音`;
  return { value, label: value === 0 ? '維持原本' : Math.abs(value) === 12 ? `${name}（${value > 0 ? '高' : '低'}八度）` : name };
});

export function AudioWorkbench({ wasmReady, encodeWav }: AudioWorkbenchProps) {
  const active = useContext(ToolActive);
  const feature = useContext(CurrentEntry)?.feature;
  const player = useRef<AudioContext | null>(null);
  const liveTone = useRef<LiveTone | null>(null);
  const liveSpace = useRef<LiveSpace | null>(null);
  const [playing, setPlaying] = useState(false);
  const revision = useRef(0);
  const [source, setSource] = useState<AudioBuffer | null>(null);
  const [sourceName, setSourceName] = useState('');
  const [sourceBytes, setSourceBytes] = useState(0);
  const [start, setStart] = useState('0');
  const [end, setEnd] = useState('');
  const [cuts, setCuts] = useState<readonly Span[]>([]);
  const [speed, setSpeed] = useState(1);
  const [semitones, setSemitones] = useState(0);
  /** 檔案原本的聲音；`source` 是調整聲道後的。 */
  const [original, setOriginal] = useState<AudioBuffer | null>(null);
  const [sides, setSides] = useState<SoundSides>('keep');
  const [denoise, setDenoise] = useState<DenoiseLevel | null>(null);
  const [chosenVocals, setVocals] = useState<VocalLevel | null>(null);
  const [tone, setTone] = useState<Tone>(FLAT);
  const [voice, setVoice] = useState<Voice>(SAME_VOICE);
  const [space, setSpace] = useState<Space | null>(null);
  const [effects, setEffects] = useState<AudioEffects>(NO_AUDIO_EFFECTS);
  /** 還沒選時是 null，依檔案決定。 */
  const [chosenFormat, setFormatId] = useState<ClipFormatId | null>(null);
  const [chosenBitrate, setBitrate] = useState<number | null>(null);
  const supported = useAudioFormats();
  // 替使用者選的格式，這個瀏覽器不一定做得到。
  const wanted = chosenFormat ?? suggestFormat(sourceName, sourceBytes, source?.duration ?? 0);
  const formatId = supported.has(wanted) ? wanted : 'mp3';
  const bitrate = fitBitrate(formatId, chosenBitrate ?? suggestBitrate(formatId, sourceName, sourceBytes, source?.duration ?? 0));
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);

  const chosenVoice = isSameVoice(voice) ? undefined : voice;
  const changed = speed !== 1 || semitones !== 0 || chosenVoice !== undefined;
  const tailSec = space ? tailSeconds(space) : 0;
  const vocalsProblem = useMemo(() => (source ? vocalProblem(source) : ''), [source]);
  const vocals = vocalsProblem ? null : chosenVocals;
  const heardSide = useMemo(() => original && onlySide(original), [original]);
  const sidesHint = !original ? '' : original.numberOfChannels === 1 ? '這段是單聲道，兩邊本來就一樣'
    : original.numberOfChannels > 2 ? '超過兩個聲道，只能維持原本'
      : sides === 'keep' && heardSide ? `只有${heardSide === 'left' ? '左' : '右'}邊有聲音，選「兩邊都用${heardSide === 'left' ? '左' : '右'}聲道」就都聽得到` : '';

  useEffect(() => () => { revision.current++; }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  async function decode(file: File): Promise<void> {
    const current = ++revision.current;
    if (player.current) stopPlaying();
    setSourceName(file.name);
    setSourceBytes(file.size);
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
        setOriginal(decoded);
        setSides('keep');
        if (feature?.preset === 'both-sides') arrange(decoded, onlySide(decoded) ?? 'keep');
        setStart('0');
        setEnd(secondsText(feature?.preset === 'ringtone' && decoded.duration > RINGTONE_MAX_SEC ? RINGTONE_KEEP_SEC * speed : decoded.duration));
        setCuts([]);
      }
    } catch {
      if (revision.current === current) setError('無法讀取這個音訊，檔案可能損壞，或這個瀏覽器不支援它的格式');
    } finally {
      if (context) await context.close();
      if (revision.current === current) setBusy(false);
    }
  }

  async function encode(clip: AudioClip, onProgress: (percent: number) => void): Promise<ArrayBuffer> {
    if (formatId === 'wav') return encodeWav(readWavPcm(clip), clip.sampleRate, clip.channels);
    try {
      // 壓縮格式的元件較大，用到時才載入。
      const { encodeCompressedAudio } = await import('../lib/audio-encode');
      return await encodeCompressedAudio(clip, formatId, bitrate, onProgress);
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
      const clipEnd = isWholeEnd(end, source.duration) ? String(source.duration) : end;
      // 取消或換檔後丟出錯誤，還沒做完的工作就會停下來。
      const stages = 1 + Number(denoise !== null) + Number(vocals !== null) + Number(changed) + Number(!isFlat(tone)) + Number(space !== null);
      let stage = 0;
      const report = (percent: number) => {
        if (revision.current !== current) throw new Error('已取消');
        setProgress(Math.floor((stage * 100 + percent) / stages));
      };
      // 剪掉中間時先接成一段，之後的步驟就和沒有剪的一樣。
      const kept = keptSpans(readRange(source.duration, start, clipEnd), cuts);
      let sound = kept.length > 1 ? joinSpans(source, kept) : source;
      let range = kept.length > 1 ? { startSec: 0, endSec: sound.duration } : kept[0]!;
      // 先檢查範圍與淡入淡出，不合理就不必白等。
      createAudioClip(sound, String(range.startSec), String(range.endSec), speed === 1 ? { ...effects, volume: 'original' } : NO_AUDIO_EFFECTS);
      const replace = (next: AudioBuffer) => {
        sound = next;
        range = { startSec: 0, endSec: next.duration };
        stage++;
      };
      if (denoise) replace(await reduceNoise(source, sound, range.startSec, range.endSec, denoise, report));
      if (vocals) replace(await reduceVocals(sound, range.startSec, range.endSec, vocals, report));
      if (changed) replace(await changeSound(sound, range.startSec, range.endSec, { speed, semitones, voice: chosenVoice }, report));
      if (!isFlat(tone)) replace(await changeTone(sound, range.startSec, range.endSec, tone, report));
      if (space) replace(await addSpace(sound, range.startSec, range.endSec, space, report));
      const clip = createAudioClip(sound, String(range.startSec), String(range.endSec), effects);
      const encoded = await encode(clip, report);
      if (revision.current === current) {
        const file = new File([encoded], `${sourceName.replace(/\.[^/.]+$/, '')}-clip.${format.extension}`, { type: format.mimeType });
        setPreview({
          url: URL.createObjectURL(file),
          file,
          format: format.name,
          seconds: clip.frames / clip.sampleRate,
        });
      }
    } catch (failure) {
      if (revision.current === current) setError(errorMessage(failure, '無法輸出選取的片段，請重試'));
    } finally {
      if (revision.current === current) {
        setBusy(false);
        setProgress(null);
      }
    }
  }

  function cancel() {
    revision.current++;
    setBusy(false);
    setProgress(null);
  }

  function stopPlaying() {
    void player.current?.close();
    player.current = null;
    liveTone.current = null;
    liveSpace.current = null;
    setPlaying(false);
  }

  /** 剪之前先聽位置、速度、音高、變聲、去人聲、低音高音與回音的效果；其他的要產生後才聽得到。 */
  function play() {
    if (!source) return;
    let sound = source;
    let from = spans[0]!.startSec;
    if (spans.length > 1) {
      try {
        sound = joinSpans(source, spans);
        from = 0;
      } catch (failure) {
        return setError(errorMessage(failure, '無法播放選取的片段，請重試'));
      }
    }
    const context = new AudioContext();
    const stop = () => { if (player.current === context) stopPlaying(); };
    // 餘音還沒結束，等它播完。
    const ended = () => {
      const left = liveSpace.current?.tailSec ?? 0;
      if (left > 0) window.setTimeout(stop, left * 1000);
      else stop();
    };
    const first = Math.round(from * sound.sampleRate);
    const last = Math.min(sound.length, first + Math.round(keptSeconds * sound.sampleRate));
    const room = new LiveSpace(context, sound.numberOfChannels, peakOf(sound, first, last), space);
    liveSpace.current = room;
    const live = new LiveTone(context, toneGains(sound, first, last), tone, room.input);
    liveTone.current = live;
    if (!changed && !vocals) {
      const node = context.createBufferSource();
      node.buffer = sound;
      node.connect(live.input);
      node.onended = ended;
      node.start(0, from, keptSeconds);
    } else {
      const filter = vocals ? new VocalReducer(sound.sampleRate, vocals) : undefined;
      const pieces = changed ? changePieces(sound, first, last, { speed, semitones, voice: chosenVoice }, filter) : soundPieces(sound, first, last, filter);
      playPieces(context, pieces, sound.sampleRate, ended, live.input);
    }
    player.current = context;
    setPlaying(true);
  }

  useEffect(() => {
    if (!active && player.current) stopPlaying();
  }, [active]);
  useEffect(() => () => void player.current?.close(), []);

  const clearResult = () => {
    if (player.current) stopPlaying();
    setPreview(null);
    setError(null);
  };

  const changeEffects = (change: Partial<AudioEffects>) => {
    setEffects((prev) => ({ ...prev, ...change }));
    clearResult();
  };

  /** 播放時也能調，不必停下來。 */
  function changeBands(next: Tone) {
    setTone(next);
    liveTone.current?.change(next);
    setPreview(null);
    setError(null);
  }

  function changeSpace(next: Space | null) {
    setSpace(next);
    liveSpace.current?.change(next);
    setPreview(null);
    setError(null);
  }

  function arrange(sound: AudioBuffer, next: SoundSides) {
    try {
      setSource(arrangeSides(sound, next));
      setSides(next);
    } catch (failure) {
      setError(errorMessage(failure, '無法調整聲道，請重試'));
    }
  }

  function changeSides(next: SoundSides) {
    if (!original) return;
    clearResult();
    arrange(original, next);
  }

  const format = CLIP_FORMATS.find(({ id }) => id === formatId)!;
  const whole = { startSec: 0, endSec: source?.duration ?? 0 };
  const selected = {
    startSec: Math.max(0, readSeconds(start, 0)),
    endSec: source && !isWholeEnd(end, source.duration) ? Math.min(source.duration, readSeconds(end, source.duration)) : whole.endSec,
  };
  /** 留下的各段；全部剪掉或選取範圍不對時是空的。 */
  const spans = selected.endSec > selected.startSec ? keptSpans(selected, cuts) : [];
  const timeline = new Timeline(spans);
  const keptSeconds = timeline.length;
  const outputSeconds = keptSeconds / speed + tailSec;
  const tooLong = formatId === 'm4r' && outputSeconds > RINGTONE_MAX_SEC;
  const problem = cuts.length > 0 && selected.endSec > selected.startSec && spans.length === 0
    ? '選取的範圍全部剪掉了，請還原其中一段，或改選其他範圍'
    : tooLong ? `iPhone 鈴聲要短於 30 秒，目前是 ${outputSeconds.toFixed(1)} 秒` : null;

  const keepRingtone = () => setEnd(secondsText(timeline.toSource((RINGTONE_KEEP_SEC - tailSec) * speed)));
  const applyPreset = usePresets({
    denoise: (on) => setDenoise(on ? 'normal' : null),
    karaoke: (on) => setVocals(on ? 'remove' : null),
    bass: (on) => setTone(on ? TONES.find(({ id }) => id === 'bass')!.tone : FLAT),
    echo: (on) => changeSpace(on ? DEFAULT_ECHO : null),
    compress: (on) => {
      setFormatId(on ? 'm4a' : null);
      setBitrate(on ? 64_000 : null);
    },
    ringtone: (on) => {
      setFormatId(on ? 'm4r' : null);
      if (on && source && outputSeconds > RINGTONE_MAX_SEC) keepRingtone();
    },
    'both-sides': (on) => {
      const next = on && original ? onlySide(original) ?? sides : 'keep';
      if (original && next !== sides) arrange(original, next);
    },
  }, source !== null);
  useEntry(busy, (entry) => {
    applyPreset(entry);
    if (entry.feature?.preset) setPreview(null);
  });

  const labelOf = <T,>(choices: ReadonlyArray<{ value: T; label: string }>, value: T) => choices.find((each) => each.value === value)!.label;
  const volumeSummary = [effects.volume === 'peak' ? '調到最大' : effects.volume !== 'original' && `${effects.volume} LUFS`, effects.fadeInSeconds > 0 && `淡入 ${effects.fadeInSeconds} 秒`,
    effects.fadeOutSeconds > 0 && `淡出 ${effects.fadeOutSeconds} 秒`, effects.reverse && '倒轉'].filter(Boolean).join('，');
  const isWhole = selected.startSec < 0.05 && isWholeEnd(end, whole.endSec);

  return (
    <>
      <Hero tool="audio" menu="換成其他音訊功能" busy={busy}>先選要做的事，再加入音訊。</Hero>
      <FilePicker what="音訊" accept={AUDIO_INPUT_ACCEPT} formats="MP3、WAV、M4A、OGG 等瀏覽器能播放的格式"
        limits="最大 32 MB" maxBytes={MAX_FILE_BYTES} disabled={busy} current={source ? sourceName : undefined}
        onFiles={([file]) => void decode(file)} />
      {source && (
        <section className="panel controls" aria-label="選取音訊區間">
          <WaveformSelector
            source={source}
            start={readSeconds(start, 0)}
            end={readSeconds(end, source.duration)}
            cuts={cuts}
            disabled={busy}
            onChange={(from, to) => {
              setStart(secondsText(from));
              setEnd(secondsText(to));
              clearResult();
            }}
          />
          <button type="button" className="btn btn--secondary waveform-play" disabled={busy || spans.length === 0} onClick={playing ? stopPlaying : play}>
            {playing ? '■ 停止' : '▶ 播放選取的片段'}
          </button>
          <div className="fold-list">
            <FoldStack part={feature?.part} others={{ cut: '剪輯', denoise: '雜音', speed: '速度', volume: '音量' }}>
              {[
                <Fold key="cut" title="選取與剪掉" open changed={!isWhole || cuts.length > 0}
                  value={`${isWhole ? '整段' : `${formatTime(selected.startSec)} – ${formatTime(selected.endSec)}`}${cuts.length > 0 ? `，剪掉 ${cuts.length} 段` : ''}`}>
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
                  </div>
                  <CutFields selected={selected} whole={whole} cuts={cuts} disabled={busy} listElsewhere={feature?.part === 'silence'}
                    onRestore={(next) => { setCuts(next); clearResult(); }}
                    onCut={(next) => {
                      setCuts(next);
                      setStart('0');
                      setEnd(secondsText(source.duration));
                      clearResult();
                    }} />
                </Fold>,
                <Fold key="silence" title="自動剪掉停頓" value="找出安靜的地方，一次剪掉">
                  <SilenceFields source={source} measure={(onProgress, signal) => measureBuffer(source, onProgress, signal)} selected={selected} cuts={cuts} disabled={busy}
                    onCut={(next) => { setCuts(next); clearResult(); }} />
                  {feature?.part === 'silence' && <CutList cuts={cuts} disabled={busy} onRestore={(next) => { setCuts(next); clearResult(); }} />}
                </Fold>,
                <Fold key="denoise" title="去除雜音" value={denoise ? DENOISE_LEVELS.find(({ id }) => id === denoise)!.label : '不去除'} changed={denoise !== null}>
                  <DenoiseField label="強度" value={denoise} disabled={busy} onChange={(level) => { setDenoise(level); clearResult(); }} />
                </Fold>,
                <Fold key="vocals" title="去人聲" value={vocals ? VOCAL_LEVELS.find(({ id }) => id === vocals)!.label : '不處理'} changed={vocals !== null}>
                  <label className="field">
                    <span className="field__label">人聲</span>
                    <select className="field__input" value={vocals ?? ''} disabled={busy || vocalsProblem !== ''}
                      onChange={(event) => { setVocals((event.currentTarget.value || null) as VocalLevel | null); clearResult(); }}>
                      <option value="">不處理</option>
                      {VOCAL_LEVELS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                    </select>
                    <span className="field__hint">{vocalsProblem || '只能減弱放在正中間的主唱，效果依歌曲而定；和聲與回音會留著，中間的鼓和樂器也會變小。'}</span>
                  </label>
                </Fold>,
                <Fold key="tone" title="低音與高音（等化器）" value={toneText(tone)} changed={!isFlat(tone)}>
                  <ToneFields tone={tone} disabled={busy} onChange={changeBands} />
                </Fold>,
                <Fold key="speed" title="播放速度" value={labelOf(AUDIO_SPEEDS, speed)} changed={speed !== 1}>
                  <label className="field">
                    <span className="field__label">速度</span>
                    <select className="field__input" value={speed} disabled={busy}
                      onChange={(event) => { setSpeed(Number(event.currentTarget.value)); clearResult(); }}>
                      {AUDIO_SPEEDS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                    </select>
                    {speed !== 1 && semitones === 0 && <span className="field__hint">聲音不會變尖或變低</span>}
                  </label>
                </Fold>,
                <Fold key="pitch" title="音高（升降 key）" value={labelOf(PITCH_CHOICES, semitones)} changed={semitones !== 0}>
                  <label className="field">
                    <span className="field__label">升降幾個半音</span>
                    <select className="field__input" value={semitones} disabled={busy}
                      onChange={(event) => { setSemitones(Number(event.currentTarget.value)); clearResult(); }}>
                      {PITCH_CHOICES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                    </select>
                    {semitones !== 0 && <span className="field__hint">1 個半音就是 1 個 key，長度不變</span>}
                  </label>
                </Fold>,
                <Fold key="voice" title="變聲" value={voiceText(voice)} changed={chosenVoice !== undefined}>
                  <VoiceFields voice={voice} disabled={busy} onChange={(next) => { setVoice(next); clearResult(); }} />
                </Fold>,
                <Fold key="space" title="回音與殘響" value={spaceText(space)} changed={space !== null}>
                  <SpaceFields space={space} disabled={busy} onChange={changeSpace} />
                </Fold>,
                <Fold key="sides" title="聲道" value={SOUND_SIDES.find(({ id }) => id === sides)!.label} changed={sides !== 'keep'}>
                  <SidesField label="左右聲道" value={sides} disabled={busy || original?.numberOfChannels !== 2} hint={sidesHint} onChange={changeSides} />
                </Fold>,
                <Fold key="volume" title="音量與淡入淡出" value={volumeSummary || '維持原本'} changed={volumeSummary !== ''}>
                  <div className="controls-grid audio-options">
                    <VolumeField peak value={effects.volume} disabled={busy} hint="太大聲的瞬間會自動壓低。" onChange={(volume) => changeEffects({ volume })} />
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
                  <label className="checkbox-row">
                    <input type="checkbox" checked={effects.reverse} disabled={busy}
                      onChange={(event) => changeEffects({ reverse: event.currentTarget.checked })} />
                    <span>倒轉播放</span>
                  </label>
                </Fold>,
                <Fold key="output" title="輸出格式" value={formatId === 'wav' ? format.name : `${format.name} · ${bitrate / 1000} kbps`}>
                  <div className="controls-grid">
                    <AudioFormatFields<ClipFormatId> id="audio-format" formats={CLIP_FORMATS} formatId={formatId} bitrate={bitrate} supported={supported} disabled={busy}
                      onChange={(next) => {
                        if (next.formatId) setFormatId(next.formatId);
                        if (next.bitrate) setBitrate(next.bitrate);
                        clearResult();
                      }} />
                  </div>
                  {formatId === 'm4r' && (
                    <p className="muted">
                      iPhone 接上電腦後，用 Finder（Windows 用「Apple 裝置」）把做好的檔案拖進 iPhone，就能在鈴聲設定裡選。
                      iOS 26 以後可以改存 M4A，傳到手機後在「檔案」App 長按檔案、按「分享」就能設成鈴聲，不必接電腦，一樣要短於 30 秒。
                    </p>
                  )}
                </Fold>,
              ]}
            </FoldStack>
          </div>
          {tooLong && (
            <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => {
              keepRingtone();
              clearResult();
            }}>只留前 {RINGTONE_KEEP_SEC} 秒</button>
          )}
          {preview && <audio controls preload="metadata" src={preview.url} aria-label="試聽成品" className="video-result__audio" />}
        </section>
      )}
      {source || busy ? (
        <ActionBar error={error ?? problem} progress={busy ? progress : null} status={busy ? (source ? '正在處理…' : '正在讀取…') : source && (
          <>
            <strong>{keptSeconds < selected.endSec - selected.startSec - 0.01 ? '留下' : '選取'} {keptSeconds.toFixed(1)} 秒{speed !== 1 && `，變速後 ${(keptSeconds / speed).toFixed(1)} 秒`}{tailSec > 0 && `，加上餘音共 ${outputSeconds.toFixed(1)} 秒`}</strong>
            <span className="muted">
              {preview ? `完成，${formatBytes(preview.file.size)}` : `檔案約 ${formatBytes(estimateAudioBytes(formatId, outputSeconds, bitrate, {
                sampleRate: source.sampleRate, channels: source.numberOfChannels,
              }))}，原本 ${formatBytes(sourceBytes)}`}
            </span>
          </>
        )}>
          {source && (
            <button className={`btn ${preview ? 'btn--secondary' : 'btn--primary'}`} type="button" disabled={busy || problem !== null || (formatId === 'wav' && !wasmReady)}
              onClick={() => void preparePreview()}>產生 {format.name}</button>
          )}
          {source && busy && <button className="btn btn--secondary" type="button" onClick={cancel}>取消</button>}
          {preview && <ContinueButton onUse={(deliver) => deliver(preview.file)} />}
          {preview && <a className="btn btn--primary" href={preview.url} download={preview.file.name}>下載 {preview.format}</a>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
