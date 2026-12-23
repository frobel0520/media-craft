// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CropSelection } from '../types';
import { CropDialog } from './CropDialog';

afterEach(cleanup);

const options = { cropRatio: 'original', rotate: 0, flipH: false, flipV: false } as const;

function open(crop: CropSelection | null = null, sameSizeCount = 0) {
  const onApply = vi.fn();
  const file = new File(['x'], 'photo.jpg', { type: 'image/jpeg' });
  render(<CropDialog task={{ file, previewUrl: 'blob:photo', crop }} options={options} sameSizeCount={sameSizeCount}
    onApply={onApply} onClose={vi.fn()} />);
  const image = screen.getByAltText<HTMLImageElement>('photo.jpg');
  Object.defineProperties(image, { naturalWidth: { value: 400 }, naturalHeight: { value: 300 } });
  fireEvent.load(image);
  return onApply;
}

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const type = (name: string, value: string) => {
  fireEvent.change(field(name), { target: { value } });
  fireEvent.blur(field(name));
};

it('applies typed numbers and arrow keys, also to pictures of the same size', () => {
  const onApply = open(null, 2);
  type('寬（px）', '200');
  type('高（px）', '9999');
  type('左邊距離（px）', '100');
  expect(field('高（px）').value).toBe('300');
  type('高（px）', '150');
  fireEvent.keyDown(screen.getByRole('group', { name: /裁切範圍/ }), { key: 'ArrowDown', shiftKey: true });
  fireEvent.click(screen.getByRole('checkbox', { name: /另外 2 張/ }));
  fireEvent.click(screen.getByRole('button', { name: '套用裁切' }));
  expect(onApply).toHaveBeenCalledWith({ x: 0.25, y: 40 / 300, width: 0.5, height: 0.5, preset: 'free' }, true);
});

it('locks the shape of ID photos and warns when the area is too small', () => {
  open();
  fireEvent.change(field('比例或證件照尺寸'), { target: { value: 'id-2in' } });
  expect(screen.getByText(/413 × 531/)).toBeTruthy();
  type('高（px）', '100');
  expect(field('寬（px）').value).toBe('78');
  expect(screen.getByText(/放大後會模糊/)).toBeTruthy();
});

it('treats the whole picture as no crop and can remove an earlier one', () => {
  const onApply = open({ x: 0.5, y: 0.5, width: 0.5, height: 0.5, preset: '1:1' });
  expect(field('左邊距離（px）').value).toBe('200');
  fireEvent.click(screen.getByRole('button', { name: '清除裁切' }));
  expect(onApply).toHaveBeenLastCalledWith(null, false);
  cleanup();
  const again = open();
  fireEvent.click(screen.getByRole('button', { name: '套用裁切' }));
  expect(again).toHaveBeenLastCalledWith(null, false);
});
