// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SortableCards } from './SortableCards';

afterEach(cleanup);

function List({ names }: { names: string[] }) {
  const [items, setItems] = useState(names.map((name, id) => ({ id, name })));
  const [message, setMessage] = useState('');
  return (
    <>
      <SortableCards items={items} label="圖片" unit="張" disabled={false} nameOf={({ name }) => name} renderThumbnail={() => null}
        renderDetails={({ name }) => <p>{name}</p>} onChange={(next, said) => { setItems(next); setMessage(said); }} />
      <output>{message}</output>
    </>
  );
}

const names = () => screen.getAllByRole('listitem').map((card) => card.querySelector('p')!.textContent);
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

it('keeps the focus where the same thing can be done again', () => {
  render(<List names={['a', 'b', 'c']} />);
  press('把第 1 張往後移');
  expect(names()).toEqual(['b', 'a', 'c']);
  expect(document.activeElement?.getAttribute('aria-label')).toBe('把第 2 張往後移');
  press('移除第 2 張');
  expect(names()).toEqual(['b', 'c']);
  expect(document.activeElement?.getAttribute('aria-label')).toBe('移除第 2 張');
  expect(screen.getByText('已移除第 2 張')).toBeTruthy();
});

it('offers no way to change the order of a single card', () => {
  render(<List names={['a', 'b']} />);
  expect(screen.getAllByRole('textbox')).toHaveLength(2);
  press('移除第 1 張');
  expect(names()).toEqual(['b']);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['移除第 1 張']);
});
