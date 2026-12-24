import { expect, it } from 'vitest';
import { describeTurn, flipOver, resetTurn, rotateBy, UPRIGHT, type TurnedCrop } from './turn';
import { fromTurned, toTurned } from './video-redact';

const source = { width: 400, height: 300 };
const crop = { id: 'free', box: { x: 10, y: 20, width: 100, height: 50 } } as const;

it('flips what is on screen, also after turning on its side', () => {
  const start: TurnedCrop = { turn: UPRIGHT, crop };
  const side = rotateBy(start, source, 1);
  expect(side).toEqual({ turn: { rotation: 90, flipH: false, flipV: false }, crop: { id: 'free', box: { x: 230, y: 10, width: 50, height: 100 } } });
  const flipped = flipOver(side, source, 'x');
  // 轉成直的之後，畫面上的左右是原本的上下。
  expect(flipped.turn).toEqual({ rotation: 90, flipH: false, flipV: true });
  expect(flipped.crop!.box).toEqual({ x: 20, y: 10, width: 50, height: 100 });
  expect(describeTurn(flipped.turn)).toBe('旋轉 90° · 水平翻轉');
  expect(describeTurn(rotateBy(flipped, source, 3).turn)).toBe('垂直翻轉');
  // 範圍一直蓋在同樣的內容上。
  expect(fromTurned(flipped.crop!.box, source, flipped.turn)).toEqual(crop.box);
  expect(toTurned(crop.box, source, flipped.turn)).toEqual(flipped.crop!.box);
});

it('comes back to the start after four turns or two flips, and on reset', () => {
  let value: TurnedCrop = { turn: UPRIGHT, crop };
  for (let turn = 0; turn < 4; turn++) value = rotateBy(value, source, 3);
  expect(value).toEqual({ turn: UPRIGHT, crop });
  expect(flipOver(flipOver(value, source, 'y'), source, 'y')).toEqual(value);
  const square = resetTurn({ turn: { rotation: 270, flipH: true, flipV: false }, crop: { id: '1:1', box: { x: 0, y: 0, width: 300, height: 300 } } }, source);
  expect(square).toEqual({ turn: UPRIGHT, crop: { id: '1:1', box: { x: 50, y: 0, width: 300, height: 300 } } });
  expect(describeTurn(UPRIGHT)).toBe('維持原始方向');
});
