// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { ModeSwitch } from './ModeSwitch';

afterEach(cleanup);

const MODES = ['a', 'b', 'c'].map((id) => ({ id, title: id.toUpperCase(), desc: '' }));

function Sample({ disabled = false }: { disabled?: boolean }) {
  const [value, setValue] = useState('a');
  return <ModeSwitch label="模式" modes={MODES} value={value} disabled={disabled} onChange={setValue} />;
}

const checked = () => screen.getByRole('radio', { checked: true });

it('moves with the arrow keys, wraps around, and jumps with Home and End', () => {
  render(<Sample />);
  checked().focus();
  for (const [key, expected] of [['ArrowRight', 'B'], ['ArrowDown', 'C'], ['ArrowRight', 'A'], ['ArrowLeft', 'C'], ['Home', 'A'], ['End', 'C']]) {
    fireEvent.keyDown(checked(), { key });
    expect(checked().textContent).toBe(expected);
    expect(document.activeElement).toBe(checked());
  }
});

it('is a single stop for the Tab key and ignores other keys', () => {
  render(<Sample />);
  expect(screen.getAllByRole('radio').map((radio) => radio.tabIndex)).toEqual([0, -1, -1]);
  fireEvent.keyDown(checked(), { key: 'x' });
  expect(checked().textContent).toBe('A');
});

it('does not change while disabled', () => {
  render(<Sample disabled />);
  fireEvent.keyDown(checked(), { key: 'ArrowRight' });
  expect(checked().textContent).toBe('A');
});
