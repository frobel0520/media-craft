import { levelAt } from './audio-mix-plan';
import { STEPS_PER_SEC } from './loudness';

/** 試聽時會用到的設定。 */
export interface MixSound {
  music: AudioBuffer;
  startSec: number;
  loop: boolean;
  /** 音樂每 20 毫秒的音量。 */
  levels: Float32Array;
  /** 說話要放大幾倍。 */
  voiceGain: number;
  voiceSec: number;
  leadSec: number;
  tailSec: number;
}

const TICK_MS = 40;
/** 按下播放後，最多等這麼久。 */
const START_MS = 2000;

export const mixSeconds = ({ voiceSec, leadSec, tailSec }: Pick<MixSound, 'voiceSec' | 'leadSec' | 'tailSec'>) => leadSec + voiceSec + tailSec;

/** 說話與音樂一起播放。說話用播放器播，很長的錄音也不必整段解開；音樂的音量照時間調整，所以可以邊聽邊改。 */
export class MixPlayer {
  private readonly context = new AudioContext();
  private readonly voice: HTMLAudioElement;
  private readonly voiceLevel = this.context.createGain();
  private readonly musicLevel = this.context.createGain();
  private node: AudioBufferSourceNode | null = null;
  private timer = 0;
  private from = 0;
  private startedAt = 0;
  private pressedAt = 0;
  private speaking = false;

  constructor(voiceUrl: string, private sound: MixSound, private readonly on: { move: (seconds: number) => void; end: () => void; fail: () => void }) {
    this.voice = new Audio(voiceUrl);
    this.context.createMediaElementSource(this.voice).connect(this.voiceLevel).connect(this.context.destination);
    this.musicLevel.connect(this.context.destination);
  }

  get seconds(): number {
    return this.from + this.context.currentTime - this.startedAt;
  }

  play(from: number): void {
    this.halt();
    // 還沒開始就關掉也會到這裡，不是錯誤。
    this.context.resume().catch(() => undefined);
    this.pressedAt = Date.now();
    this.from = from;
    this.startedAt = this.context.currentTime;
    const { music, startSec, loop, leadSec } = this.sound;
    const length = music.duration - startSec;
    if (loop || from < length) {
      this.node = this.context.createBufferSource();
      Object.assign(this.node, { buffer: music, loop, loopStart: startSec, loopEnd: music.duration });
      this.node.connect(this.musicLevel);
      this.node.start(0, startSec + (from % length));
    }
    this.musicLevel.gain.cancelScheduledValues(0);
    this.musicLevel.gain.setValueAtTime(levelAt(this.sound.levels, from * STEPS_PER_SEC), this.context.currentTime);
    this.voiceLevel.gain.value = this.sound.voiceGain;
    this.voice.currentTime = Math.max(0, from - leadSec);
    // 手機只准在按下按鈕的當下開始播放，所以還沒輪到說話時也先播一下再暫停。
    this.speak();
    if (from < leadSec) this.hush();
    this.timer = window.setInterval(() => this.tick(), TICK_MS);
  }

  /** 播放中改設定；位置不變。 */
  change(sound: MixSound): void {
    const before = this.sound;
    this.sound = sound;
    const moved = before.music !== sound.music || before.startSec !== sound.startSec || before.loop !== sound.loop || before.leadSec !== sound.leadSec;
    if (moved) this.play(Math.min(this.seconds, mixSeconds(sound)));
    else this.voiceLevel.gain.setTargetAtTime(sound.voiceGain, this.context.currentTime, 0.03);
  }

  close(): void {
    this.halt();
    this.voice.removeAttribute('src');
    void this.context.close();
  }

  private tick(): void {
    if (this.context.state !== 'running') {
      // 沒有接喇叭或耳機時，播放不會開始。
      if (Date.now() - this.pressedAt > START_MS) this.on.fail();
      return;
    }
    const { seconds } = this;
    const { leadSec, voiceSec, levels } = this.sound;
    if (seconds >= mixSeconds(this.sound)) {
      this.halt();
      return this.on.end();
    }
    if (!this.speaking && seconds >= leadSec && seconds < leadSec + voiceSec - 0.1) this.speak();
    this.musicLevel.gain.setTargetAtTime(levelAt(levels, seconds * STEPS_PER_SEC), this.context.currentTime, 0.03);
    this.on.move(seconds);
  }

  private speak(): void {
    this.speaking = true;
    this.voice.play().catch((error: unknown) => {
      // 剛開始播就暫停也會到這裡，不是錯誤。
      if ((error as DOMException).name !== 'AbortError') this.on.fail();
    });
  }

  private hush(): void {
    this.speaking = false;
    this.voice.pause();
  }

  private halt(): void {
    window.clearInterval(this.timer);
    this.hush();
    this.node?.stop();
    this.node?.disconnect();
    this.node = null;
  }
}
