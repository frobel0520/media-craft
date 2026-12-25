// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { PLAIN_LOOK } from '../lib/picture-look';
import type { OutputFormat, ProcessOptions } from '../types';
import { ImageCompressFields, ImageSizeFields } from './ImageOutputFields';

afterEach(cleanup);

function setup(initial: Partial<ProcessOptions> = {}, kinds = { png: false, lossy: true }, unsupported: OutputFormat[] = []) {
  let latest!: ProcessOptions;
  function Form() {
    const [options, setOptions] = useState<ProcessOptions>({
      mode: 'compress', outputFormat: 'image/webp', quality: 82, targetBytes: null, pngColors: null, webpLossless: false, sizeMode: 'original', sizeValue: 1920,
      rotate: 0, flipH: false, flipV: false, cropRatio: 'original', ...PLAIN_LOOK, fileNameTemplate: '{name}', ...initial,
    });
    latest = options;
    const onChange = (change: Partial<ProcessOptions>) => setOptions({ ...options, ...change });
    return <><ImageCompressFields options={options} kinds={kinds} unsupported={unsupported} onChange={onChange} /><ImageSizeFields options={options} onChange={onChange} /></>;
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

it('keeps a WebP exactly the same on request, and always where the browser cannot write WebP', () => {
  const options = setup();
  change('壓縮方式', 'lossless');
  expect(options()).toMatchObject({ webpLossless: true, targetBytes: null });
  expect(screen.queryByLabelText(/壓縮品質/)).toBeNull();
  expect(screen.getByText(/照片會變大，改用「指定品質」更小/)).toBeTruthy();
  change('壓縮方式', 'target');
  expect(options()).toMatchObject({ webpLossless: false, targetBytes: 500 * 1024 });
  cleanup();

  const limited = setup({}, undefined, ['image/webp']);
  expect(screen.getByLabelText<HTMLSelectElement>('壓縮方式').value).toBe('lossless');
  expect(screen.queryByRole('option', { name: '指定品質' })).toBeNull();
  expect(screen.queryByLabelText(/壓縮品質/)).toBeNull();
  change('壓縮方式', 'target');
  expect(limited().targetBytes).toBe(500 * 1024);
  expect(screen.getByText(/先減少顏色/)).toBeTruthy();
  cleanup();

  // 其他格式沒有這個選項。
  setup({ outputFormat: 'image/jpeg', webpLossless: true });
  expect(screen.getByLabelText<HTMLSelectElement>('壓縮方式').value).toBe('quality');
  expect(screen.queryByRole('option', { name: /無損/ })).toBeNull();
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

it('shows what matters for the files at hand when each keeps its format', () => {
  setup({ outputFormat: 'same', pngColors: 256 });
  expect(screen.getByLabelText('壓縮品質：82%')).toBeTruthy();
  expect(screen.queryByLabelText(/最多幾種顏色/)).toBeNull();
  cleanup();
  const png = setup({ outputFormat: 'same', pngColors: 256 }, { png: true, lossy: false });
  expect(screen.queryByLabelText(/壓縮品質/)).toBeNull();
  change('壓縮方式', 'quality');
  expect(png().pngColors).toBeNull();
  cleanup();
  const both = setup({ outputFormat: 'same', pngColors: 256 }, { png: true, lossy: true });
  expect(screen.getByLabelText('壓縮品質：82%')).toBeTruthy();
  change('PNG 最多幾種顏色', '');
  expect(both().pngColors).toBeNull();
  // 換成別種壓縮方式再換回來，PNG 維持剛才選的。
  change('壓縮方式', 'target');
  change('壓縮方式', 'quality');
  expect(both()).toMatchObject({ targetBytes: null, pngColors: null });
});
