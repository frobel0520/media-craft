import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { SOUND_SIDES, type SoundSides } from '../lib/audio-sides';
import { Timeline, type Span } from '../lib/cuts';
import { DENOISE_LEVELS, type DenoiseLevel } from '../lib/denoise';
import type { VideoSound } from '../lib/music-track';
import type { Space } from '../lib/space';
import { isSameVoice, SAME_VOICE, type Voice } from '../lib/voice';
import { DenoiseField, SidesField, VolumeField } from './AudioFormatFields';
import { SpaceFields, spaceText, VoiceFields, voiceText } from './VoiceFields';
import { playMusic, useVideoMusic, VideoMusicFields } from './VideoMusicFields';

const MAX_VOLUME = 300;
/** 背景音樂要讓人聲聽得清楚，所以配樂預設小聲。 */
const MUSIC_VOLUME = 30;

/** 輸出影片的聲音：要不要保留、多大聲、加不加配樂。`silent` 是影片本來就沒有聲音；`tooFast` 是加快到聽不清楚。 */
export function useVideoSound(silent: boolean, tooFast: boolean) {
  const [keep, setKeep] = useState(true);
  /** 百分比 */
  const [volume, setVolume] = useState(100);
  /** 統一音量的目標（LUFS）；null 是自己調整。 */
  const [level, setLevel] = useState<number | null>(null);
  const [noise, setNoise] = useState<DenoiseLevel | null>(null);
  const [arrangement, setArrangement] = useState<SoundSides>('keep');
  const [chosenVoice, setVoice] = useState<Voice>(SAME_VOICE);
  const [chosenSpace, setSpace] = useState<Space | null>(null);
  const videoMusic = useVideoMusic(MUSIC_VOLUME);
  const { song, music } = videoMusic;
  /** 不能調的原因。 */
  const locked = !keep ? '已經取消「保留聲音」' : silent ? '這部影片本來就沒有聲音' : tooFast ? '加快超過 2 倍時聽不清楚，不保留原本的聲音。可以加配樂' : '';
  const heard = locked ? 0 : level === null ? volume : 100;
  const loudness = locked ? null : level;
  const denoise = heard === 0 ? null : noise;
  const sides = heard === 0 ? 'keep' : arrangement;
  const voice = heard === 0 || isSameVoice(chosenVoice) ? undefined : chosenVoice;
  const space = heard === 0 ? undefined : chosenSpace ?? undefined;
  const sound = useMemo<VideoSound>(() => ({ originalVolume: heard / 100, loudness, denoise, sides, voice, space, music }), [heard, loudness, denoise, sides, voice, space, music]);
  return {
    keep, setKeep, volume, setVolume, level, setLevel, noise, setNoise, arrangement, setArrangement, chosenVoice, setVoice, chosenSpace, setSpace, silent, tooFast, locked, heard, sound, videoMusic,
    /** 還不知道影片有沒有聲音時，先當作有。 */
    wanted: (keep && (level !== null || volume > 0) && !tooFast) || music !== null,
    /** 聲音要重新處理，不能照原樣放進去。 */
    changes: music !== null || loudness !== null || denoise !== null || sides !== 'keep' || voice !== undefined || space !== undefined || (heard !== 0 && heard !== 100),
    /** 收起來時各組顯示的值，以及改過沒有。 */
    folds: {
      volume: {
        value: keep && silent ? '這部影片沒有聲音' : heard === 0 ? '靜音' : loudness !== null ? `統一音量（${loudness} LUFS）` : heard === 100 ? '維持原本' : `${heard}%`,
        changed: !keep || level !== null || volume !== 100,
      },
      denoise: { value: DENOISE_LEVELS.find(({ id }) => id === denoise)?.label ?? '不去除', changed: denoise !== null },
      sides: { value: SOUND_SIDES.find(({ id }) => id === sides)!.label.replace(/（.*/, ''), changed: sides !== 'keep' },
      voice: { value: voiceText(voice ?? SAME_VOICE), changed: voice !== undefined },
      space: { value: spaceText(space ?? null), changed: space !== undefined },
      music: { value: videoMusic.summary, changed: song !== null },
    },
    /** 要先知道影片有沒有聲音。不能看 `silent`，不然問到答案後又會變成不需要問。 */
    needsInfo: song !== null || (keep && (level !== null || noise !== null || arrangement !== 'keep' || !isSameVoice(chosenVoice) || chosenSpace !== null || volume !== 100)),
    /** 會影響結果的設定。 */
    key: [heard, loudness, denoise, sides, voice, space, videoMusic.key],
  };
}

type VideoSoundState = ReturnType<typeof useVideoSound>;

/** 播放器只能調小聲，要調大、或換成別的聲音時得接到混音器；接上後不能拆開，所以記住每個播放器用的是哪一個。 */
const boosters = new WeakMap<HTMLVideoElement, GainNode>();
/** WebKit 接上混音器時會自己把播放器切成靜音，那不是使用者按的。 */
const mutedByBrowser = new WeakSet<HTMLVideoElement>();
const isMuted = (video: HTMLVideoElement) => video.muted && !mutedByBrowser.has(video);

function setLoudness(video: HTMLVideoElement, volume: number, replaced: boolean, getContext: () => AudioContext): void {
  let booster = boosters.get(video);
  if (!booster && (volume > 1 || replaced)) {
    const context = getContext();
    booster = context.createGain();
    // 輸出時太大聲的地方會調小，試聽也只壓快要破音的部分。
    const limiter = new DynamicsCompressorNode(context, { threshold: -1, knee: 0, ratio: 20, attack: 0.003 });
    const { muted } = video;
    context.createMediaElementSource(video).connect(booster).connect(limiter).connect(context.destination);
    boosters.set(video, booster);
    if (video.muted && !muted) {
      mutedByBrowser.add(video);
      video.addEventListener('volumechange', () => { if (!video.muted) mutedByBrowser.delete(video); });
    }
  }
  if (booster) {
    booster.gain.value = replaced ? 0 : volume;
    void (booster.context as AudioContext).resume();
  }
  video.volume = booster ? 1 : volume;
}

/** 影片播放、暫停或跳到別的地方時，一起開始或停下另外放的聲音。 */
function followPlayer(video: HTMLVideoElement, begin: () => (() => void) | null): () => void {
  let stopSound: (() => void) | null = null;
  const stop = () => {
    stopSound?.();
    stopSound = null;
  };
  const start = () => {
    stop();
    stopSound = begin();
  };
  const startIfPlaying = () => {
    if (!video.paused) start();
  };
  const stops = ['pause', 'waiting', 'seeking', 'ended', 'emptied'];
  video.addEventListener('playing', start);
  video.addEventListener('seeked', startIfPlaying);
  video.addEventListener('ratechange', startIfPlaying);
  for (const name of stops) video.addEventListener(name, stop);
  startIfPlaying();
  return () => {
    stop();
    video.removeEventListener('playing', start);
    video.removeEventListener('seeked', startIfPlaying);
    video.removeEventListener('ratechange', startIfPlaying);
    for (const name of stops) video.removeEventListener(name, stop);
  };
}

/** 播放預覽時照設定的音量放原本的聲音（可以變聲、加回音），並一起放配樂。`kept` 是影片保留的各段；`sound` 是 null 時照原樣播放。 */
export function useSoundPreview(player: RefObject<HTMLVideoElement | null>, file: File | null, sound: VideoSound | null, kept: readonly Span[]) {
  const audio = useRef<AudioContext | null>(null);
  const getContext = () => (audio.current ??= new AudioContext());
  const volume = sound?.originalVolume ?? 1;
  const music = sound?.music ?? null;
  /** 讀不到聲音時改放原本的。 */
  const [failed, setFailed] = useState<File | null>(null);
  const changed = sound && (sound.voice || sound.space) && file && failed !== file ? sound : null;
  useEffect(() => () => void audio.current?.close(), []);
  useEffect(() => {
    if (player.current) setLoudness(player.current, volume, changed !== null, getContext);
  }, [player, volume, changed, kept]);
  useEffect(() => {
    const video = player.current;
    if (!video || !changed || !file) return;
    return followPlayer(video, () => {
      // 超過 2 倍的部分，完成後也沒有聲音。
      if (video.playbackRate > 2) return null;
      const context = getContext();
      void context.resume();
      let stop: (() => void) | null = null;
      let stopped = false;
      // 處理聲音的元件較大，用到時才載入。
      void import('../lib/voice-preview').then(({ playChanged }) => {
        if (!stopped) stop = playChanged(context, video, file, changed, () => isMuted(video), () => setFailed(file));
      });
      return () => {
        stopped = true;
        stop?.();
      };
    });
  }, [player, file, changed, kept]);
  useEffect(() => {
    const video = player.current;
    if (!video || !music || !kept[0]) return;
    const timeline = new Timeline(kept);
    const { startSec } = kept[0];
    return followPlayer(video, () => {
      const { currentTime } = video;
      const elapsed = currentTime < startSec ? currentTime - startSec : timeline.toOutput(currentTime);
      return playMusic(getContext(), music, elapsed, timeline.length - elapsed);
    });
  }, [player, music, kept]);
}

const NO_ENCODER = '這個瀏覽器無法調整影片的聲音，請更新瀏覽器，或改用電腦上的 Chrome、Edge。';

/** 要不要保留聲音、多大聲。 */
export function VideoVolumeFields({ videoSound, disabled }: { videoSound: VideoSoundState; disabled: boolean }) {
  const { keep, setKeep, setVolume, level, setLevel, tooFast, locked, heard, videoMusic } = videoSound;
  return (
    <div className="video-sound">
      <label className="checkbox-row">
        <input type="checkbox" checked={keep && !tooFast} disabled={disabled || tooFast} onChange={(event) => setKeep(event.currentTarget.checked)} />
        <span>保留聲音</span>
      </label>
      {typeof AudioEncoder === 'undefined' ? <p className="field__hint">{NO_ENCODER}</p> : keep && (
        <>
          {level === null && <label className="field">
            <span className="field__label">音量：{heard}%</span>
            <input type="range" min={0} max={MAX_VOLUME} step={10} value={heard} disabled={disabled || locked !== ''}
              onChange={(event) => setVolume(Number(event.currentTarget.value))} />
            <span className="field__hint">{locked || `100% 是原本的音量，超過就是調大。${videoMusic.song ? '' : '播放上面的影片就能試聽。'}`}</span>
          </label>}
          <VolumeField value={level ?? 'original'} label="調整方式" original="自己調整" disabled={disabled || locked !== ''} hint="太大聲的瞬間會自動壓低，完成後才聽得到。"
            onChange={(value) => setLevel(typeof value === 'number' ? value : null)} />
        </>
      )}
    </div>
  );
}

/** 去除雜音、把聲音放到另一邊、變聲，或加上回音。 */
export function VideoVoiceField({ kind, videoSound, disabled }: { kind: 'denoise' | 'sides' | 'voice' | 'space'; videoSound: VideoSoundState; disabled: boolean }) {
  const { noise, setNoise, arrangement, setArrangement, chosenVoice, setVoice, chosenSpace, setSpace, locked } = videoSound;
  if (typeof AudioEncoder === 'undefined') return <p className="field__hint">{NO_ENCODER}</p>;
  const off = disabled || locked !== '';
  return (
    <>
      {{
        denoise: <DenoiseField label="強度" value={noise} disabled={off} onChange={setNoise} />,
        sides: (
          <SidesField label="左右聲道" value={arrangement} disabled={off} onChange={setArrangement}
            hint={arrangement === 'keep' && !locked ? '只有一邊有聲音時，選「兩邊都用左聲道」或「兩邊都用右聲道」。' : undefined} />
        ),
        voice: <VoiceFields hint="播放上面的影片就能試聽。" voice={chosenVoice} disabled={off} onChange={setVoice} />,
        space: <SpaceFields space={chosenSpace} disabled={off} tail="播放上面的影片就能試聽。影片結束時，餘音也會跟著停。" onChange={setSpace} />,
      }[kind]}
      {locked && <p className="field__hint">{locked}</p>}
    </>
  );
}

/** 背景音樂；選好之後可以決定要不要留下影片原本的聲音。 */
export function VideoSongFields({ videoSound, disabled }: { videoSound: VideoSoundState; disabled: boolean }) {
  const { keep, setKeep, tooFast, silent, videoMusic } = videoSound;
  return (
    <VideoMusicFields videoMusic={videoMusic} disabled={disabled}>
      {!silent && !tooFast && (
        <label className="checkbox-row">
          <input type="checkbox" checked={keep} disabled={disabled} onChange={(event) => setKeep(event.currentTarget.checked)} />
          <span>保留影片原本的聲音</span>
        </label>
      )}
    </VideoMusicFields>
  );
}
