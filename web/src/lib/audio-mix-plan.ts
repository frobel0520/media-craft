import type { Stereo } from './audio-join';
import { STEPS_PER_SEC, toLufs } from './loudness';

/** 說話時音樂要小聲多少。 */
export const DUCK_LEVELS = [
  { id: 'none', label: '不變', db: 0 },
  { id: 'light', label: '小一點', db: -6 },
  { id: 'normal', label: '明顯變小', db: -12 },
  { id: 'strong', label: '幾乎聽不到', db: -24 },
] as const;
export type DuckLevel = (typeof DUCK_LEVELS)[number]['id'];

/** 說話前後可以多放幾秒音樂。 */
export const MIX_PADS = [0, 2, 3, 5, 10] as const;

/** 說話的錄音最長 3 小時。 */
export const VOICE_MAX_SEC = 3 * 3600;
export const VOICE_MAX_BYTES = 500 * 1024 * 1024;

/** 句子之間的停頓比這短時，音樂維持小聲，才不會一直忽大忽小。 */
const PAUSE_SEC = 1.2;
/** 比這短的多半是碰撞或咳嗽，不當成說話。 */
const SHORTEST_SEC = 0.2;
/** 開口之前音樂就先變小聲；說完之後慢慢變回來。 */
const ATTACK_SEC = 0.4;
const RELEASE_SEC = 1.2;

const FADE_IN_SEC = 1;
const FADE_OUT_SEC = 3;
/** 音樂檔很小聲時最多放大 4 倍，不然只會聽到雜音。 */
const MAX_BOOST = 4;

/** 說話的音量與每 20 毫秒的能量。 */
export interface Voice {
  /** 整段的音量（LUFS）；太短或全是靜音時是 null。 */
  loudness: number | null;
  powers: ArrayLike<number>;
}

/**
 * 每 20 毫秒是不是在說話。錄音的底噪各不相同，所以看底噪與說話的音量，取中間當作分界，
 * 但不離說話的音量太近或太遠。
 */
export function findSpeech({ loudness, powers }: Voice): Uint8Array {
  const talking = new Uint8Array(powers.length);
  if (loudness === null) return talking;
  // 前後各 40 毫秒平均，單一個很短的尖峰才不會影響。
  const levels = Float32Array.from(talking, (_, step) => {
    let sum = 0;
    let count = 0;
    for (let near = Math.max(0, step - 2); near <= Math.min(powers.length - 1, step + 2); near++, count++) sum += powers[near]!;
    return toLufs(Math.max(1e-12, sum / count));
  });
  const floor = levels.slice().sort()[Math.floor(levels.length / 10)]!;
  const border = Math.min(loudness - 8, Math.max(loudness - 22, (floor + loudness) / 2));
  let runs: [from: number, to: number][] = [];
  for (let step = 0; step < levels.length; step++) {
    if (levels[step]! < border) continue;
    const last = runs.at(-1);
    if (last?.[1] === step) last[1] = step + 1;
    else runs.push([step, step + 1]);
  }
  runs = runs.filter(([from, to]) => to - from >= SHORTEST_SEC * STEPS_PER_SEC);
  runs.forEach(([from, to], index) => {
    const next = runs[index + 1]?.[0];
    talking.fill(1, from, next !== undefined && next - to < PAUSE_SEC * STEPS_PER_SEC ? next : to);
  });
  return talking;
}

export interface MusicPlan {
  speech: Uint8Array;
  voiceLoudness: number | null;
  musicLoudness: number | null;
  /** 0–1；1 是和說話一樣大聲。 */
  volume: number;
  duck: DuckLevel;
  leadSec: number;
  tailSec: number;
}

/** 音樂在每 20 毫秒的音量，從輸出的開頭算到結尾；兩個時間點之間的音量平順地變化。 */
export function musicLevels({ speech, voiceLoudness, musicLoudness, volume, duck, leadSec, tailSec }: MusicPlan): Float32Array {
  const lead = Math.round(leadSec * STEPS_PER_SEC);
  const steps = lead + speech.length + Math.round(tailSec * STEPS_PER_SEC);
  const levels = new Float32Array(steps + 1);
  levels.set(speech, lead);
  const [attack, release] = [1 / (ATTACK_SEC * STEPS_PER_SEC), 1 / (RELEASE_SEC * STEPS_PER_SEC)];
  for (let step = 1; step <= steps; step++) levels[step] = Math.max(levels[step]!, levels[step - 1]! - release);
  for (let step = steps - 1; step >= 0; step--) levels[step] = Math.max(levels[step]!, levels[step + 1]! - attack);

  const matched = voiceLoudness === null || musicLoudness === null ? 1 : Math.min(MAX_BOOST, 10 ** ((voiceLoudness - musicLoudness) / 20));
  const { db } = DUCK_LEVELS.find(({ id }) => id === duck)!;
  const [fadeIn, fadeOut] = [FADE_IN_SEC, FADE_OUT_SEC].map((seconds) => Math.min(seconds * STEPS_PER_SEC, steps / 4));
  return levels.map((amount, step) => (
    matched * volume * 10 ** ((db * amount) / 20) * Math.min(1, step / fadeIn!, (steps - step) / fadeOut!)
  ));
}

/** 第 `step` 個 20 毫秒的音量；可以有小數。 */
export function levelAt(levels: Float32Array, step: number): number {
  const at = Math.min(levels.length - 1, Math.max(0, step));
  const before = Math.floor(at);
  return levels[before]! + ((levels[before + 1] ?? levels[before]!) - levels[before]!) * (at - before);
}

/** 重複播放的接合處各淡入淡出 5 毫秒，才不會有「啪」一聲。 */
const EDGE_SEC = 0.005;

export interface MixedMusic {
  music: Stereo;
  sampleRate: number;
  startSec: number;
  /** 比說話短時從頭重複。 */
  loop: boolean;
  levels: Float32Array;
}

/** 音樂放到第 `frame` 格時，在檔案裡的位置；已經放完時是 null。 */
export function placeOf(frame: number, length: number, startFrame: number, loop: boolean): number | null {
  const whole = Math.max(1, length - startFrame);
  if (!loop && frame >= whole) return null;
  return startFrame + (frame % whole);
}

/** 把音樂加到說話上；`from` 是這一段在輸出裡從第幾格開始。 */
export function mixMusic([left, right]: Stereo, from: number, { music, sampleRate, startSec, loop, levels }: MixedMusic): Stereo {
  const { length } = music[0];
  const startFrame = Math.min(length - 1, Math.round(startSec * sampleRate));
  const edge = EDGE_SEC * sampleRate;
  const mixed: Stereo = [left.slice(), right.slice()];
  for (let index = 0; index < left.length; index++) {
    const place = placeOf(from + index, length, startFrame, loop);
    if (place === null) break;
    const gain = levelAt(levels, ((from + index) / sampleRate) * STEPS_PER_SEC) * Math.min(1, (place - startFrame + 1) / edge, (length - place) / edge);
    mixed[0][index]! += music[0][place]! * gain;
    mixed[1][index]! += music[1][place]! * gain;
  }
  return mixed;
}
