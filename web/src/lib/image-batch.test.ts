import { expect, it, vi } from 'vitest';
import { saveBatchImage, validateBatchImages } from './image-batch';

const file = (name: string, size = 10) => new File([new Uint8Array(size)], name);

it('accepts JPEG, PNG and WebP within the limits', () => {
  expect(validateBatchImages([file('a.JPG'), file('b.png'), file('c.webp')])).toBeNull();
  expect(validateBatchImages([file('a.gif')])).toMatch(/JPEG/);
  expect(validateBatchImages([file('a.png', 0)])).toMatch(/非空白/);
  expect(validateBatchImages(Array.from({ length: 51 }, (_, i) => file(`${i}.png`)))).toBe('最多 50 張圖片');
  expect(validateBatchImages([Object.defineProperty(file('a.png'), 'size', { value: 201 * 1024 * 1024 })])).toMatch(/200 MB/);
});

it('keeps the format, except where it cannot be transparent or the browser cannot write it', async () => {
  const canvas = (supported: string[]) => ({
    convertToBlob: vi.fn(async ({ type }: { type: string }) => new Blob(['x'], { type: supported.includes(type) ? type : 'image/png' })),
  }) as unknown as OffscreenCanvas;
  const save = async (name: string, transparent: boolean, supported = ['image/jpeg', 'image/webp']) => {
    const { name: saved, type } = await saveBatchImage(canvas(supported), file(name), 'frame', transparent);
    return [saved, type];
  };
  expect(await save('a.jpeg', false)).toEqual(['a-frame.jpg', 'image/jpeg']);
  expect(await save('a.jpeg', true)).toEqual(['a-frame.png', 'image/png']);
  expect(await save('a.webp', true)).toEqual(['a-frame.webp', 'image/webp']);
  expect(await save('a.webp', false, ['image/jpeg'])).toEqual(['a-frame.png', 'image/png']);
});
