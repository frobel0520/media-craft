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
  fireEvent.click(screen.getByRole('button', { name: '套用' }));
  expect(onApply).toHaveBeenCalledWith({ angle: 0, x: 0.25, y: 40 / 300, width: 0.5, height: 0.5, preset: 'free' }, true);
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
  const onApply = open({ angle: 0, x: 0.5, y: 0.5, width: 0.5, height: 0.5, preset: '1:1' });
  expect(field('左邊距離（px）').value).toBe('200');
  fireEvent.click(screen.getByRole('button', { name: '恢復原圖' }));
  expect(onApply).toHaveBeenLastCalledWith(null, false);
  cleanup();
  const again = open();
  fireEvent.click(screen.getByRole('button', { name: '套用' }));
  expect(again).toHaveBeenLastCalledWith(null, false);
});

it('keeps the same area while straightening and remembers the angle', () => {
  const onApply = open();
  fireEvent.change(screen.getByRole('slider', { name: /轉正/ }), { target: { value: '5' } });
  expect(screen.getByText('轉正：向右 5°')).toBeTruthy();
  expect(screen.getByAltText('photo.jpg').style.transform).toMatch(/^rotate\(5deg\) scale\(1\.11/);
  // 自動切掉邊緣後，整個範圍還是全選。
  expect(field('寬（px）').value).toBe('357');
  fireEvent.click(screen.getByRole('button', { name: '套用' }));
  expect(onApply).toHaveBeenLastCalledWith({ angle: 5, x: 0, y: 0, width: 1, height: 1, preset: 'free' }, false);
  cleanup();
  const again = open({ angle: 5, x: 0.25, y: 0.25, width: 0.5, height: 0.5, preset: 'free' });
  type('角度（度）', '-2.5');
  expect(screen.getByText('轉正：向左 2.5°')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '不轉' }));
  expect(field('左邊距離（px）').value).toBe('100');
  fireEvent.click(screen.getByRole('button', { name: '套用' }));
  expect(again.mock.lastCall![0]).toMatchObject({ angle: 0, preset: 'free' });
});
