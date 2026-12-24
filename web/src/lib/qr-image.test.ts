import { describe, expect, it } from 'vitest';
import { makeQrCode } from './qr-code';
import { colorProblem, logoHole, qrScale, qrSvg } from './qr-image';

const look = { color: '#000000', background: '#ffffff', margin: 4 };

describe('logoHole', () => {
  it.each([[10, 1], [60, 1], [60, 3], [60, 1 / 3], [600, 1], [1200, 2]])('never hides more than can be repaired (%i letters, ratio %d)', (length, ratio) => {
    const qr = makeQrCode('a'.repeat(length), 'H', { minVersion: 5 });
    const hole = logoHole(qr, ratio)!;
    const hidden: Record<number, Set<number>> = {};
    for (let y = hole.y; y < hole.y + hole.height; y++) {
      for (let x = hole.x; x < hole.x + hole.width; x++) {
        const at = qr.codewordAt(x, y);
        if (at) (hidden[at.block] ??= new Set()).add(at.index);
      }
    }
    for (const { size } of Object.values(hidden)) expect(size).toBeLessThanOrEqual(qr.correctable * 0.6);
    // 在正中間，而且大到看得清楚。
    expect([hole.x * 2 + hole.width, hole.y * 2 + hole.height]).toEqual([qr.size, qr.size]);
    expect(Math.max(hole.width, hole.height) / qr.size).toBeGreaterThan(0.2);
    expect(hole.width > hole.height).toBe(ratio > 1);
  });
});

it('keeps every cell a whole number of pixels', () => {
  expect(qrScale(29, 4, 1024)).toBe(28);
  expect(qrScale(177, 4, 100)).toBe(1);
});

describe('qrSvg', () => {
  it('draws each dark cell once', async () => {
    const qr = makeQrCode('https://example.com');
    const svg = await qrSvg(qr, look, 10, null).text();
    const drawn = [...svg.matchAll(/M(\d+) (\d+)h(\d+)v1/g)].flatMap(([, x, y, length]) => Array.from({ length: Number(length) }, (_, at) => `${Number(x) + at - 4},${Number(y) - 4}`));
    const dark = Array.from({ length: qr.size ** 2 }, (_, at) => [at % qr.size, Math.floor(at / qr.size)]).filter(([x, y]) => qr.isDark(x, y)).map(String);
    expect(drawn.sort()).toEqual(dark.sort());
    expect(svg).toContain(`width="${(qr.size + 8) * 10}"`);
  });

  it('has no background when transparent, and carries the logo inside', async () => {
    const qr = makeQrCode('https://example.com', 'H', { minVersion: 5 });
    const svg = await qrSvg(qr, { ...look, background: null }, 10, { url: 'data:image/png;base64,AA==', ratio: 2 }).text();
    expect(svg.match(/<path/g)).toHaveLength(1);
    const [, width, height] = svg.match(/<image .*?width="([\d.]+)" height="([\d.]+)" href="data:image\/png;base64,AA=="/)!;
    expect(Number(width) / Number(height)).toBeCloseTo(2);
  });
});

it('warns about colours that phones cannot read', () => {
  const problem = (color: string, background: string | null) => colorProblem({ ...look, color, background });
  expect(problem('#000000', '#ffffff')).toBe('');
  expect(problem('#1a4fa0', '#fff4d6')).toBe('');
  expect(problem('#ffcc00', '#ffffff')).toMatch(/太接近/);
  expect(problem('#ffffff', '#000000')).toMatch(/背景比圖案深/);
  expect(problem('#000000', null)).toBe('');
  expect(problem('#ffee88', null)).toMatch(/太淺/);
});
