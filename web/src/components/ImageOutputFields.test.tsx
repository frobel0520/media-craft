// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { PLAIN_LOOK } from '../lib/picture-look';
import type { ProcessOptions } from '../types';
import { ImageOutputFields } from './ImageOutputFields';

afterEach(cleanup);

function setup(initial: Partial<ProcessOptions> = {}) {
  let latest!: ProcessOptions;
  function Form() {
    const [options, setOptions] = useState<ProcessOptions>({
      mode: 'compress', outputFormat: 'image/webp', quality: 82, targetBytes: null, pngColors: null, sizeMode: 'original', sizeValue: 1920,
      rotate: 0, flipH: false, flipV: false, cropRatio: 'original', ...PLAIN_LOOK, fileNameTemplate: '{name}', ...initial,
    });
    latest = options;
    return <ImageOutputFields options={options} onChange={(change) => setOptions({ ...options, ...change })} />;
  }
  render(<Form />);
  return () => latest;
}
const change = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('switches between a fixed quality and a size limit in KB', () => {
  const options = setup();
  change('壓縮方式', 'target');
  expect(options().targetBytes).toBe(500 * 1024);
  expect(screen.queryByLabelText(/壓縮品質/)).toBeNull();
  change('每張上限（KB）', '200');
  expect(options().targetBytes).toBe(200 * 1024);
  change('壓縮方式', 'quality');
  expect(options().targetBytes).toBeNull();
});

it('reduces the colours of a PNG, and only of a PNG', () => {
  const options = setup({ outputFormat: 'image/png' });
  change('壓縮方式', 'colors');
  expect(options()).toMatchObject({ pngColors: 256, targetBytes: null });
  change('最多幾種顏色', '64');
  expect(options().pngColors).toBe(64);
  change('壓縮方式', 'target');
  expect(options()).toMatchObject({ pngColors: null, targetBytes: 500 * 1024 });
  cleanup();
  setup({ pngColors: 64 });
  expect(screen.queryByLabelText('最多幾種顏色')).toBeNull();
  expect(screen.queryByRole('option', { name: /減少顏色/ })).toBeNull();
});

it('keeps the last usable number while typing and corrects it on leaving the field', () => {
  const options = setup({ sizeMode: 'width', sizeValue: 800 });
  const field = screen.getByLabelText<HTMLInputElement>('像素（px）');
  change('像素（px）', '');
  expect(options().sizeValue).toBe(800);
  expect(field.getAttribute('aria-invalid')).toBe('true');
  fireEvent.blur(field);
  expect(field.value).toBe('800');
  change('像素（px）', '99999');
  fireEvent.blur(field);
  expect(options().sizeValue).toBe(16384);
});

it('starts from a fitting number when the unit changes', () => {
  const options = setup();
  change('輸出尺寸', 'longest');
  change('像素（px）', '1000');
  change('輸出尺寸', 'height');
  expect(options()).toMatchObject({ sizeMode: 'height', sizeValue: 1000 });
  change('輸出尺寸', 'percent');
  expect(options().sizeValue).toBe(50);
  expect(screen.getByLabelText<HTMLInputElement>('縮小到（%）').value).toBe('50');
});

it('offers no size limit for formats that cannot be compressed', () => {
  setup({ outputFormat: 'image/bmp', targetBytes: 1024 });
  expect(screen.getByLabelText<HTMLSelectElement>('壓縮方式').disabled).toBe(true);
  expect(screen.queryByLabelText('每張上限（KB）')).toBeNull();
});
