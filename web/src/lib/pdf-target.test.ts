import { describe, expect, it } from 'vitest';
import { bestStep, PDF_TARGET_STEPS, settingAt } from './pdf-target';

it('goes from print quality to barely readable, always getting smaller', () => {
  expect(settingAt(0)).toEqual({ dpi: 200, quality: 0.85 });
  const last = settingAt(PDF_TARGET_STEPS - 1);
  expect([last.dpi, Number(last.quality.toFixed(2))]).toEqual([60, 0.35]);
  for (let step = 1; step < PDF_TARGET_STEPS; step++) {
    expect(settingAt(step).dpi).toBeLessThan(settingAt(step - 1).dpi);
    expect(settingAt(step).quality).toBeLessThan(settingAt(step - 1).quality);
  }
});

describe('bestStep', () => {
  const real = (step: number) => 1000 * 0.85 ** step;
  async function search(budget: number, wrong: (step: number) => number) {
    const measured: number[] = [];
    const step = await bestStep({
      steps: 24, budget,
      estimate: async (candidate) => real(candidate) * wrong(candidate),
      measure: async (candidate) => {
        measured.push(candidate);
        return { fits: real(candidate) <= budget, ratio: 1 / wrong(candidate) };
      },
    });
    return { step, measured };
  }

  it('finds the best one that fits, even when the estimate is off', async () => {
    for (const wrong of [() => 1, () => 0.4, () => 2.5]) {
      for (const budget of [2000, 900, 300, 55, 25]) {
        const { step, measured } = await search(budget, wrong);
        const answer = Array.from({ length: 24 }, (_, index) => index).find((index) => real(index) <= budget)!;
        expect(step).toBe(answer);
        expect(measured.length).toBeLessThanOrEqual(3);
      }
    }
  });

  it('still ends with something that fits when the estimate keeps changing', async () => {
    const { step } = await search(300, (candidate) => (candidate % 2 ? 0.6 : 1.7));
    expect(real(step!)).toBeLessThanOrEqual(300);
  });

  it('returns null when nothing fits', async () => {
    expect(await search(5, () => 1)).toEqual({ step: null, measured: [23] });
    expect((await search(5, () => 0.1)).step).toBeNull();
  });
});
