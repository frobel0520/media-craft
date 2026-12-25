// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Deliver } from '../lib/save-file';
import { ContinueButton, ContinueWith } from './ContinueButton';
import { FeatureHome } from './FeatureHome';
import { ToolActive } from './ToolPane';

afterEach(cleanup);

const photo = (name: string) => new File(['photo'], name, { type: 'image/png' });

it('hands the result over, but not after the user has moved to another tool', () => {
  const handed = vi.fn();
  let finish: Deliver = () => {};
  const tool = (active: boolean) => (
    <ContinueWith value={handed}>
      <ToolActive value={active}><ContinueButton onUse={(deliver) => { finish = deliver; }} /></ToolActive>
    </ContinueWith>
  );
  const { rerender } = render(tool(true));
  fireEvent.click(screen.getByRole('button', { name: '接著處理' }));
  expect(handed).not.toHaveBeenCalled();
  const file = photo('a.png');
  finish(file);
  expect(handed).toHaveBeenCalledExactlyOnceWith(file);
  rerender(tool(false));
  finish(file);
  expect(handed).toHaveBeenCalledTimes(1);
});

it('lists what can be done with the files that were handed over, replacing earlier ones', () => {
  const onOpen = vi.fn();
  const first = [photo('a.png')];
  const { rerender } = render(<FeatureHome recent={[]} onForget={vi.fn()} onOpen={onOpen} />);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'pdf' } });
  rerender(<FeatureHome recent={[]} onForget={vi.fn()} given={first} onOpen={onOpen} />);
  expect(screen.getByText('可以對這個檔案做的事')).toBeTruthy();
  expect(screen.getByText('a.png')).toBeTruthy();
  expect(screen.queryByText('壓縮影片')).toBeNull();

  const both = [photo('b.png'), photo('c.png')];
  rerender(<FeatureHome recent={[]} onForget={vi.fn()} given={both} onOpen={onOpen} />);
  expect(screen.getByText('b.png 等 2 個檔案')).toBeTruthy();
  expect(screen.queryByText('圖片去背')).toBeNull();
  expect(screen.getByText('其他功能一次處理一個檔案，請分開選。')).toBeTruthy();
  fireEvent.click(screen.getByText('拼貼與並排'));
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tool: 'collage' }), both);
  // 選了以後就清掉，回到首頁時不會留著舊檔案。
  expect(screen.getByRole('heading', { name: '常用功能' })).toBeTruthy();
});
