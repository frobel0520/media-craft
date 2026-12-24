import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { AUDIO_INPUT_ACCEPT } from '../lib/audio-format';
import { Timeline, type Span } from '../lib/cuts';
import { matchesAccept, sortFiles } from '../lib/file-accept';
import { decodeMusic, FADE_OUT_SEC, MUSIC_MAX_BYTES, type VideoMusic } from '../lib/music-track';
import { formatDuration } from '../lib/video-compress';
import { NumberField } from './NumberField';

interface MusicSettings {
  /** 百分比 */
  volume: number;
  originalVolume: number;
  startSec: number;
  loop: boolean;
  fadeOut: boolean;
}

/** 背景音樂要讓人聲聽得清楚，所以配樂預設小聲。 */
const DEFAULTS: MusicSettings = { volume: 30, originalVolume: 100, startSec: 0, loop: true, fadeOut: true };

type Song = { id: number; name: string; buffer: AudioBuffer };
let songCount = 0;

/** 影片的配樂。`noOriginal`：影片原本的聲音不能用的原因；null 是本來就沒有影片，例如用照片做的。 */
export function useVideoMusic(noOriginal: string | null) {
  const [song, setSong] = useState<Song | null>(null);
  const [settings, setSettings] = useState<MusicSettings>(noOriginal === null ? { ...DEFAULTS, volume: 100 } : DEFAULTS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const { volume, startSec, loop, fadeOut } = settings;
  const originalVolume = noOriginal === '' ? settings.originalVolume : 0;
  const music = useMemo<VideoMusic | null>(
    () => song && { buffer: song.buffer, startSec, loop, fadeOut, volume: volume / 100, originalVolume: originalVolume / 100 },
    [song, startSec, loop, fadeOut, volume, originalVolume],
  );
  return {
    song, settings, loading, error, music, noOriginal, originalVolume,
    change: (patch: Partial<MusicSettings>) => setSettings((previous) => ({ ...previous, ...patch })),
    remove() {
      setSong(null);
      setError('');
    },
    async choose(files: File[]) {
      const { accepted: [file], notice } = sortFiles(files, {
        accepts: (candidate) => matchesAccept(candidate, AUDIO_INPUT_ACCEPT), formats: 'MP3、WAV、M4A、OGG', multiple: false, maxBytes: MUSIC_MAX_BYTES,
      });
      setError(notice);
      if (!file) return;
      setLoading(true);
      try {
        const buffer = await decodeMusic(file);
        setSong({ id: ++songCount, name: file.name, buffer });
        setSettings((previous) => ({ ...previous, startSec: 0 }));
      } catch {
        setError(`${file.name}：無法讀取，檔案可能損壞，或這個瀏覽器不支援它的格式`);
      } finally {
        setLoading(false);
      }
    },
    summary: !song ? '沒有加' : `${song.name}，${noOriginal === null ? `音量 ${volume}%` : `配樂 ${volume}%，原本的聲音 ${originalVolume}%`}`,
    /** 會影響結果的設定。 */
    key: song && [song.id, settings, originalVolume],
  };
}

/** 從片段的第 `elapsedSec` 秒開始放配樂，再放 `leftSec` 秒。回傳停止的方法。 */
export function playMusic(context: AudioContext, music: VideoMusic, elapsedSec: number, leftSec: number): (() => void) | null {
  const length = music.buffer.duration - music.startSec;
  const into = Math.max(0, elapsedSec);
  if (leftSec <= 0 || (!music.loop && into >= length)) return null;
  void context.resume();
  const now = context.currentTime;
  const gain = context.createGain();
  gain.connect(context.destination);
  const fade = music.fadeOut ? Math.min(1, leftSec / FADE_OUT_SEC) : 1;
  gain.gain.setValueAtTime(music.volume * fade, now);
  if (music.fadeOut) {
    gain.gain.setValueAtTime(music.volume * fade, now + Math.max(0, leftSec - FADE_OUT_SEC));
    gain.gain.linearRampToValueAtTime(0, now + leftSec);
  }
  const node = context.createBufferSource();
  Object.assign(node, { buffer: music.buffer, loop: music.loop, loopStart: music.startSec, loopEnd: music.buffer.duration });
  node.connect(gain);
  node.start(now + Math.max(0, -elapsedSec), music.startSec + (into % length));
  node.stop(now + leftSec);
  return () => node.stop();
}

/** 播放預覽時一起放配樂，輸出前就能調好音量。`kept` 是影片保留的各段。 */
export function useMusicPreview(player: RefObject<HTMLVideoElement | null>, music: VideoMusic | null, kept: readonly Span[]) {
  const audio = useRef<AudioContext | null>(null);
  useEffect(() => () => void audio.current?.close(), []);
  useEffect(() => {
    const video = player.current;
    if (!video || !music || !kept[0]) return;
    const timeline = new Timeline(kept);
    const { startSec } = kept[0];
    video.volume = music.originalVolume;
    let stopSound: (() => void) | null = null;
    const stop = () => {
      stopSound?.();
      stopSound = null;
    };
    const start = () => {
      stop();
      const { currentTime } = video;
      const elapsed = currentTime < startSec ? currentTime - startSec : timeline.toOutput(currentTime);
      stopSound = playMusic((audio.current ??= new AudioContext()), music, elapsed, timeline.length - elapsed);
    };
    const startIfPlaying = () => {
      if (!video.paused) start();
    };
    const stops = ['pause', 'waiting', 'seeking', 'ended', 'emptied'];
    video.addEventListener('playing', start);
    video.addEventListener('seeked', startIfPlaying);
    for (const name of stops) video.addEventListener(name, stop);
    startIfPlaying();
    return () => {
      stop();
      video.removeEventListener('playing', start);
      video.removeEventListener('seeked', startIfPlaying);
      for (const name of stops) video.removeEventListener(name, stop);
      video.volume = 1;
    };
  }, [player, music, kept]);
}

export function VideoMusicFields({ videoMusic, disabled }: { videoMusic: ReturnType<typeof useVideoMusic>; disabled: boolean }) {
  const { song, settings, change, loading, error, noOriginal, originalVolume } = videoMusic;
  const input = useRef<HTMLInputElement>(null);
  if (typeof AudioEncoder === 'undefined') return <p className="field__hint">這個瀏覽器無法加配樂，請更新瀏覽器，或改用電腦上的 Chrome、Edge。</p>;
  const lastStart = song ? Math.max(0, Math.floor((song.buffer.duration - 1) * 10) / 10) : 0;
  return (
    <>
      <input ref={input} type="file" hidden accept={AUDIO_INPUT_ACCEPT} aria-label="配樂檔案" onChange={(event) => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        void videoMusic.choose(files);
      }} />
      <div className="music-file">
        <button type="button" className="btn btn--secondary" disabled={disabled || loading} onClick={() => input.current?.click()}>
          {song ? '更換' : '選取'}音樂
        </button>
        {song && <button type="button" className="btn btn--ghost" disabled={disabled || loading} onClick={videoMusic.remove}>移除</button>}
        <p className="field__hint" role="status">
          {loading ? '正在讀取…' : song ? `${song.name} · ${formatDuration(song.buffer.duration)}` : 'MP3、WAV、M4A、OGG 等，最大 32 MB'}
        </p>
      </div>
      {error && <p role="alert" className="alert alert--error">{error}</p>}
      {song && (
        <>
          <div className="field-grid">
            <label className="field">
              <span className="field__label">配樂音量：{settings.volume}%</span>
              <input type="range" min={5} max={100} step={5} value={settings.volume} disabled={disabled}
                onChange={(event) => change({ volume: Number(event.currentTarget.value) })} />
            </label>
            {noOriginal !== null && <label className="field">
              <span className="field__label">原本的聲音：{originalVolume}%</span>
              <input type="range" min={0} max={100} step={5} value={originalVolume} disabled={disabled || noOriginal !== ''}
                onChange={(event) => change({ originalVolume: Number(event.currentTarget.value) })} />
              <span className="field__hint">{noOriginal || '調到 0% 就只放配樂'}</span>
            </label>}
            <NumberField id="video-music-start" label="從音樂的第幾秒開始" decimals={1} value={settings.startSec} min={0} max={lastStart}
              onChange={(startSec) => change({ startSec })} />
          </div>
          <div className="audio-toggles">
            <label className="checkbox-row">
              <input type="checkbox" checked={settings.loop} disabled={disabled} onChange={(event) => change({ loop: event.currentTarget.checked })} />
              <span>音樂比影片短時重複播放</span>
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={settings.fadeOut} disabled={disabled} onChange={(event) => change({ fadeOut: event.currentTarget.checked })} />
              <span>結尾淡出 {FADE_OUT_SEC} 秒</span>
            </label>
          </div>
          <p className="field__hint">播放上面的影片就能試聽，音量可以邊聽邊調。</p>
        </>
      )}
    </>
  );
}
