// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Span } from '../lib/cuts';
import type { Levels } from '../lib/silence';
import { CutFields } from './CutFields';
import { SilenceFields } from './SilenceFields';

afterEach(cleanup);

/** 說話 3 秒、安靜 2 秒、說話 3 秒、安靜 0.6 秒、說話 3 秒。 */
const levels: Levels = {
  db: Float32Array.from([[150, -12], [100, -60], [150, -12], [30, -60], [150, -12]].flatMap(([steps, db]) => Array<number>(steps!).fill(db!))),
  durationSec: 11.6,
};
const whole = { startSec: 0, endSec: 11.6 };
const measure = vi.fn(async (_onProgress: (percent: number) => void, _signal: AbortSignal) => levels);
const file = {};

function Tool({ source = file }: { source?: object }) {
  const [cuts, setCuts] = useState<readonly Span[]>([]);
  return (
    <>
      <CutFields selected={whole} whole={whole} cuts={cuts} disabled={false} onCut={setCuts} onRestore={setCuts} />
      <SilenceFields source={source} measure={measure} selected={whole} cuts={cuts} disabled={false} onCut={setCuts} />
    </>
  );
}
const find = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: '找出並剪掉' })); });
const listed = () => screen.queryAllByRole('listitem').map((item) => item.textContent);

it('adds the pauses to the list of cuts, where they can be put back', async () => {
  measure.mockClear();
  render(<Tool />);
  await find();
  expect(listed()).toEqual(['剪掉 0:03.2 – 0:04.9還原']);
  expect(screen.getByRole('status').textContent).toContain('找到 1 處，共剪掉 1.7 秒');
  fireEvent.change(screen.getByLabelText('停頓超過'), { target: { value: '0.5' } });
  await find();
  expect(listed()).toHaveLength(2);
  // 換標準再找一次，不必重新量音量。
  expect(measure).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '全部還原' }));
  expect(listed()).toEqual([]);
});

it('says so when there is nothing to cut', async () => {
  render(<Tool />);
  fireEvent.change(screen.getByLabelText('停頓超過'), { target: { value: '5' } });
  await find();
  expect(screen.getByRole('status').textContent).toContain('沒有找到安靜的地方');
});

it('explains a failure and drops the work when the file changes', async () => {
  measure.mockRejectedValueOnce(new Error('這部影片沒有聲音'));
  const { rerender } = render(<Tool />);
  await find();
  expect(screen.getByRole('status').textContent).toBe('這部影片沒有聲音');

  let stopped: AbortSignal | undefined;
  measure.mockImplementationOnce((onProgress, signal) => {
    stopped = signal;
    onProgress(40);
    return new Promise(() => undefined);
  });
  await find();
  expect(screen.getByRole('button', { name: '正在聽… 40%' })).toBeTruthy();
  rerender(<Tool source={{}} />);
  expect(stopped!.aborted).toBe(true);
  expect(screen.getByRole('button', { name: '找出並剪掉' })).toBeTruthy();
});
