import { expect, it } from 'vitest';
import { STILL, type Motion } from './shake-motion';
import { framesWithin, moveAt, planSteady, STEADY_LEVELS, zoomFor, type ShakeFrame, type SteadyPlan } from './shake-path';

const TALL = 9 / 16;
const [LIGHT, NORMAL, STRONG] = STEADY_LEVELS;

/** 固定的亂數。 */
function dice(seed: number) {
  return () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648 - 0.5;
}
/** 依鏡頭的位置做出每一格的動作。 */
function shots(count: number, place: (index: number) => Partial<Motion>, fps = 30): ShakeFrame[] {
  const at = (index: number): Motion => ({ ...STILL, ...place(index) });
  return Array.from({ length: count }, (_, index) => {
    const [now, before] = [at(index), at(Math.max(0, index - 1))];
    return { at: index / fps, cut: false, seen: true, motion: { x: now.x - before.x, y: now.y - before.y, angle: now.angle - before.angle, zoom: now.zoom - before.zoom } };
  });
}
/** 移回來之後，畫面從一格到下一格還抖多少。 */
function shaking(frames: readonly ShakeFrame[], { moves, crop }: SteadyPlan) {
  const bigger = 1 / (1 - crop);
  let [x, sum] = [0, 0];
  const path = frames.map(({ motion }, index) => (x += motion.x) + moves[index]!.x / bigger);
  for (let index = 1; index < path.length - 1; index++) sum += (path[index - 1]! - 2 * path[index]! + path[index + 1]!) ** 2;
  return Math.sqrt(sum / path.length);
}
/** 輸出的四個角都在原本的畫面裡。 */
function isCovered({ x, y, angle, zoom }: Motion): boolean {
  const [cos, sin, scale] = [Math.cos(angle), Math.sin(angle), Math.exp(zoom)];
  return [[-0.5, -TALL / 2], [0.5, -TALL / 2], [-0.5, TALL / 2], [0.5, TALL / 2]].every(([left, top]) => {
    const [u, v] = [left! - x, top! - y];
    return Math.abs((cos * u + sin * v) / scale) <= 0.5 + 1e-9 && Math.abs((cos * v - sin * u) / scale) <= TALL / 2 + 1e-9;
  });
}

const random = dice(5);
const jitter = Array.from({ length: 300 }, () => ({ x: random() * 0.02, y: random() * 0.02, angle: random() * 0.02 }));
const handheld = shots(300, (index) => jitter[index]!);

it('finds how much larger the picture must be to cover the corners', () => {
  expect(zoomFor(STILL, TALL)).toBeCloseTo(1);
  expect(zoomFor({ ...STILL, x: 0.05 }, TALL)).toBeCloseTo(1 / 0.9);
  expect(zoomFor({ ...STILL, zoom: Math.log(1.25) }, TALL)).toBeCloseTo(0.8);
  expect(zoomFor({ ...STILL, x: 0.6 }, TALL)).toBe(Infinity);
});

it.each(STEADY_LEVELS)('removes the shaking without showing empty corners: $title', (level) => {
  const plan = planSteady(handheld, TALL, level);
  expect(plan.moves.every(isCovered)).toBe(true);
  expect(plan.crop).toBeLessThanOrEqual(level.crop + 0.003);
  expect(shaking(handheld, plan)).toBeLessThan(shaking(handheld, { ...plan, moves: handheld.map(() => STILL) }) / 20);
});

it('keeps a steady pan as it is, also at the start and the end', () => {
  const { moves, crop } = planSteady(shots(200, (index) => ({ x: index * 0.004 })), TALL, STRONG);
  expect(crop).toBeLessThan(0.005);
  expect(Math.max(...moves.map(({ x }) => Math.abs(x)))).toBeLessThan(5e-4);
});

it('gives up some steadiness instead of cutting off more than allowed', () => {
  // 忽然轉向另一邊：完全拉平的話，畫面會跑到外面。
  const turn = shots(240, (index) => ({ x: 0.4 / (1 + Math.exp((index - 120) / 6)) + (jitter[index]?.x ?? 0) }));
  for (const level of [LIGHT, NORMAL, STRONG]) {
    const plan = planSteady(turn, TALL, level);
    expect(plan.moves.every(isCovered)).toBe(true);
    expect(plan.crop).toBeLessThanOrEqual(level.crop + 0.003);
    expect(shaking(turn, plan)).toBeLessThan(shaking(turn, { ...plan, moves: turn.map(() => STILL) }) / 5);
  }
});

it('handles every scene on its own', () => {
  const second = handheld.map((frame, index) => ({ ...frame, at: frame.at + 10, cut: index === 0, motion: index ? frame.motion : { ...STILL, x: 0.7 } }));
  const both = planSteady([...handheld, ...second], TALL, NORMAL);
  const alone = planSteady(handheld, TALL, NORMAL);
  expect(both.moves).toHaveLength(600);
  expect(both.moves[320]!.x).toBeCloseTo(alone.moves[20]!.x, 6);
  expect(both.crop).toBeCloseTo(alone.crop, 6);
});

it('fills in a picture whose movement could not be seen', () => {
  const pan = shots(100, (index) => ({ x: index * 0.004 }));
  const blind = pan.map((frame, index) => (index === 50 || index === 51 ? { ...frame, seen: false, motion: STILL } : frame));
  expect(Math.max(...planSteady(blind, TALL, NORMAL).moves.map(({ x }) => Math.abs(x)))).toBeLessThan(5e-4);
});

it('copes with one or two pictures, and with none', () => {
  expect(planSteady([], TALL, NORMAL)).toEqual({ times: [], moves: [], speeds: [], tall: TALL, crop: 0 });
  for (const count of [1, 2]) expect(planSteady(handheld.slice(0, count), TALL, NORMAL).moves.every(isCovered)).toBe(true);
});

it('is quick enough to change the setting of a long video', () => {
  const long = shots(36_000, (index) => jitter[index % 300]!, 60);
  const began = performance.now();
  planSteady(long, TALL, STRONG);
  expect(performance.now() - began).toBeLessThan(6000);
});

it('looks up the movement of the picture on screen', () => {
  const plan: SteadyPlan = { times: [0, 0.1, 0.2], moves: [1, 2, 3].map((x) => ({ ...STILL, x })), speeds: [], tall: TALL, crop: 0 };
  expect([-1, 0.04, 0.06, 0.1, 0.149, 0.16, 9].map((at) => moveAt(plan, at)!.x)).toEqual([1, 1, 2, 2, 2, 3, 3]);
  expect(moveAt({ times: [], moves: [], speeds: [], tall: TALL, crop: 0 }, 0)).toBeUndefined();
});

it('keeps the picture that is on screen when the part begins', () => {
  const frames = shots(10, () => ({}), 10);
  expect(framesWithin(frames, 0.25, 0.5).map(({ at }) => at)).toEqual([0.2, 0.3, 0.4, 0.5]);
});

it('moves on with the camera when a picture stays longer than the others, but never shows an empty corner', () => {
  const pan = shots(100, (index) => ({ x: index * 0.004, y: jitter[index]!.y / 4 }));
  const plan = planSteady(pan, TALL, NORMAL);
  const [on, late] = [moveAt(plan, 50 / 30)!, moveAt(plan, 50 / 30, 0.01)!];
  expect(late.x - on.x).toBeCloseTo((0.004 * 30 * 0.01) / (1 - plan.crop), 4);
  for (let index = 0; index < 100; index++) for (const by of [-0.5, -0.02, 0.02, 0.5]) expect(isCovered(moveAt(plan, index / 30, by)!)).toBe(true);
});
