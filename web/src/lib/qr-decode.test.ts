import { describe, expect, it } from 'vitest';
import { CHECK_WORDS, makeQrCode, QR_LEVELS } from './qr-code';
import { correctWords, decodeQr } from './qr-decode';

/** 固定順序的亂數，失敗時才重現得出來。 */
function random(seed: number) {
  return (below: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return (seed >>> 8) % below;
  };
}

describe('decodeQr', () => {
  it.each([
    '0123456789012', 'HELLO WORLD $%*+-./:', 'https://example.com/path?q=1#x', '中文、emoji 🎉 與 mixed', 'a', '7', 'WIFI:T:WPA;S:Home;P:pass\\;word;;',
  ])('reads back %s', (text) => {
    for (const level of QR_LEVELS) {
      const code = makeQrCode(text, level);
      expect(decodeQr(code)).toEqual({ text, level: code.level });
    }
  });

  it('reads every version and every mask', () => {
    for (let version = 1; version <= 40; version++) {
      const code = makeQrCode(`v${version}`, 'L', { minVersion: version, mask: version % 8 });
      expect([version, decodeQr(code)?.text]).toEqual([version, `v${version}`]);
    }
  });

  it('repairs damage up to what the level allows', () => {
    const next = random(5);
    const code = makeQrCode('https://example.com/damaged', 'H');
    const flipped = new Set<string>();
    // 等級 H 每個區塊約三成；這裡弄髒中間 8 × 8 的一塊。
    const middle = Math.floor(code.size / 2) - 4;
    for (let index = 0; index < 64; index++) if (next(2)) flipped.add(`${middle + (index % 8)},${middle + Math.floor(index / 8)}`);
    const damaged = { size: code.size, isDark: (x: number, y: number) => code.isDark(x, y) !== flipped.has(`${x},${y}`) };
    expect(decodeQr(damaged)?.text).toBe('https://example.com/damaged');
    expect(decodeQr({ size: code.size, isDark: (x, y) => (x * 7 + y * 3) % 5 < 2 })).toBeNull();
  });
});

describe('correctWords', () => {
  it('repairs half as many words as there are checks, and says so when there are more', () => {
    const next = random(11);
    const checks = CHECK_WORDS.M[4]!;
    for (let round = 0; round < 40; round++) {
      // 全部是 0 也是正確的一組，加上錯誤就能測。
      const words = Array<number>(60).fill(0);
      const wrong = new Set<number>();
      while (wrong.size < checks / 2) wrong.add(next(words.length));
      for (const at of wrong) words[at] = 1 + next(255);
      expect(correctWords(words, checks)).toBe(true);
      expect(words.every((word) => word === 0)).toBe(true);
    }
    const lost = Array.from({ length: 60 }, () => next(256));
    expect(correctWords(lost, checks)).toBe(false);
  });
});
