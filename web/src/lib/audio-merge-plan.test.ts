import { describe, expect, it } from 'vitest';
import { planAudioMerge, type AudioInfo } from './audio-merge-plan';

const info = (durationSec: number, sampleRate = 44_100, channels = 2): AudioInfo => ({ durationSec, sampleRate, channels });

describe('planAudioMerge', () => {
  it('adds the gaps between the parts, not before or after', () => {
    expect(planAudioMerge([info(10), info(20), info(5)], 2, 'wav', 0).durationSec).toBe(39);
    expect(planAudioMerge([info(10)], 2, 'wav', 0).durationSec).toBe(10);
    expect(planAudioMerge([], 2, 'wav', 0).durationSec).toBe(0);
  });

  it('keeps the original sample rate when every part shares it and the format allows it', () => {
    const rate = (format: 'wav' | 'mp3' | 'm4a' | 'opus', ...rates: number[]) => planAudioMerge(rates.map((value) => info(1, value)), 0, format, 128_000).sampleRate;
    expect([rate('wav', 44_100, 44_100), rate('wav', 16_000, 16_000), rate('wav', 44_100, 48_000)]).toEqual([44_100, 16_000, 48_000]);
    expect([rate('m4a', 44_100, 44_100), rate('m4a', 16_000, 16_000), rate('opus', 44_100, 44_100)]).toEqual([44_100, 48_000, 48_000]);
    expect([rate('mp3', 44_100, 44_100), rate('mp3', 32_000, 32_000), rate('mp3', 16_000, 16_000)]).toEqual([44_100, 32_000, 48_000]);
  });

  it('stays mono only when every part is mono, and estimates the size from that', () => {
    const mono = planAudioMerge([info(60, 16_000, 1), info(60, 16_000, 1)], 0, 'wav', 0);
    expect(mono).toMatchObject({ channels: 1, estimatedBytes: 44 + 120 * 16_000 * 2 });
    expect(planAudioMerge([info(60, 16_000, 1), info(60, 16_000, 6)], 0, 'wav', 0).channels).toBe(2);
    expect(planAudioMerge([info(60), info(60)], 0, 'm4a', 128_000).estimatedBytes).toBe(1_920_000);
  });
});
