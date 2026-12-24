// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { WaveformSelector } from './WaveformSelector';

const source = { duration: 10, length: 100, numberOfChannels: 1, getChannelData: () => new Float32Array(100) } as unknown as AudioBuffer;

beforeEach(() => {
  // 波形寬 1000 px、長 10 秒，所以 100 px 等於 1 秒。
  Element.prototype.getBoundingClientRect = () => ({ left: 0, width: 1000 }) as DOMRect;
  Element.prototype.setPointerCapture = () => undefined;
});

afterEach(cleanup);

function setup(start = 2, end = 8, disabled = false) {
  const onChange = vi.fn();
  render(<WaveformSelector source={source} start={start} end={end} cuts={[]} disabled={disabled} onChange={onChange} />);
  const area = document.querySelector('.waveform')!;
  const pointer = (type: string, clientX: number) => fireEvent(area, new MouseEvent(type, { bubbles: true, clientX, button: 0 }));
  return { onChange, pointer };
}

it.each([[400, 600], [600, 400]])('selects the dragged range from %s to %s px', (from, to) => {
  const { onChange, pointer } = setup();
  pointer('pointerdown', from);
  pointer('pointermove', to);
  expect(onChange).toHaveBeenLastCalledWith(4, 6);
});

it('moves one edge when the drag starts on its handle and never crosses the other', () => {
  const { onChange, pointer } = setup();
  pointer('pointerdown', 210);
  pointer('pointermove', 300);
  expect(onChange).toHaveBeenLastCalledWith(3, 8);
  pointer('pointermove', 950);
  expect(onChange).toHaveBeenLastCalledWith(7.99, 8);
});

it('moves the nearest edge on a simple click', () => {
  const { onChange, pointer } = setup();
  pointer('pointerdown', 700);
  pointer('pointerup', 701);
  expect(onChange).toHaveBeenLastCalledWith(2, 7);
});

it('supports the keyboard', () => {
  const { onChange } = setup();
  const [startHandle, endHandle] = screen.getAllByRole('slider');
  fireEvent.keyDown(startHandle, { key: 'ArrowRight' });
  expect(onChange).toHaveBeenLastCalledWith(2.1, 8);
  fireEvent.keyDown(endHandle, { key: 'ArrowRight', shiftKey: true });
  expect(onChange).toHaveBeenLastCalledWith(2, 9);
  fireEvent.keyDown(endHandle, { key: 'End' });
  expect(onChange).toHaveBeenLastCalledWith(2, 10);
  fireEvent.keyDown(startHandle, { key: 'a' });
  expect(onChange).toHaveBeenCalledTimes(3);
});

it('ignores input while disabled', () => {
  const { onChange, pointer } = setup(2, 8, true);
  pointer('pointerdown', 400);
  pointer('pointermove', 600);
  fireEvent.keyDown(screen.getAllByRole('slider')[0], { key: 'Home' });
  expect(onChange).not.toHaveBeenCalled();
});
