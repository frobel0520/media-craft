import { expect, it } from 'vitest';
import type { ProcessOptions } from '../types';
import { FEATURES } from './features';
import {
  DEFAULT_IMAGE_SETTINGS, describeCompression, describeSize, describeTurn, outputKinds, sameFormat, settingsFor,
} from './image-settings';

const feature = (title: string) => FEATURES.find((each) => each.title === title)!;
const start = (title: string, previous: ProcessOptions = DEFAULT_IMAGE_SETTINGS) => settingsFor(feature(title), previous, true);
const also = (title: string, previous: ProcessOptions) => settingsFor(feature(title), previous, false);

it('gets ready for the chosen feature', () => {
  expect(start('壓縮圖片')).toMatchObject({ outputFormat: 'same', quality: 82, pngColors: 256 });
  expect(start('壓縮 PNG')).toMatchObject({ outputFormat: 'image/png', pngColors: 256 });
  expect(start('圖片轉檔')).toMatchObject({ outputFormat: 'image/jpeg', quality: 92, pngColors: null });
  expect(start('調整圖片尺寸')).toMatchObject({ outputFormat: 'same', sizeMode: 'longest', sizeValue: 1920, quality: 92 });
  expect(start('加強照片銳利度').sharpen).toBe(40);
  expect(start('清除照片隱私資訊').mode).toBe('lossless-strip');
  // 不是為了變小的功能，不動 PNG 的顏色。
  for (const title of ['裁切與旋轉圖片', '照片轉正', '圖片調色']) expect(start(title)).toMatchObject({ outputFormat: 'same', quality: 92, pngColors: null });
});

it('starts over without pictures, but keeps the naming rule', () => {
  const used: ProcessOptions = { ...start('調整圖片尺寸'), saturation: -100, fileNameTemplate: '{name}-a' };
  expect(start('壓縮圖片', used)).toEqual({ ...DEFAULT_IMAGE_SETTINGS, fileNameTemplate: '{name}-a' });
});

it('adds to what is already set while working on the same pictures', () => {
  const converted = start('圖片轉檔');
  const sized = also('調整圖片尺寸', { ...converted, outputFormat: 'image/webp' });
  expect(sized).toMatchObject({ outputFormat: 'image/webp', sizeMode: 'longest' });
  const small = also('壓縮圖片', { ...sized, sizeMode: 'width', sizeValue: 800 });
  expect(small).toMatchObject({ outputFormat: 'image/webp', quality: 82, sizeMode: 'width', sizeValue: 800 });
  // 自己選過的格式、尺寸與銳利度不會被蓋掉。
  expect(also('圖片轉檔', small).outputFormat).toBe('image/webp');
  expect(also('調整圖片尺寸', small)).toEqual(small);
  expect(also('加強照片銳利度', { ...small, sharpen: 10 }).sharpen).toBe(10);
  expect(also('清除照片隱私資訊', small)).toEqual({ ...small, mode: 'lossless-strip' });
});

it('keeps the format of each file when the browser can write it', () => {
  expect(sameFormat('jpeg', ['image/webp', 'image/avif'])).toBe('image/jpeg');
  expect(sameFormat('webp', [])).toBe('image/webp');
  expect(sameFormat('webp', ['image/webp'])).toBeNull();
  expect(sameFormat('avif', ['image/avif'])).toBe('image/webp');
  expect(sameFormat('avif', ['image/avif', 'image/webp'])).toBeNull();
  for (const format of ['png', 'gif', 'bmp', 'ico', 'svg', 'unknown'] as const) expect(sameFormat(format, [])).toBe('image/png');
  expect(outputKinds([], [])).toEqual({ png: false, lossy: true });
  expect(outputKinds(['jpeg', undefined], [])).toEqual({ png: false, lossy: true });
  expect(outputKinds(['png', 'gif'], [])).toEqual({ png: true, lossy: false });
  expect(outputKinds(['png', 'jpeg'], [])).toEqual({ png: true, lossy: true });
  // 存不了 WebP 時，兩種都有可能。
  expect(outputKinds(['webp'], ['image/webp'])).toEqual({ png: true, lossy: true });
});

it('sums up each group in a few words', () => {
  const kinds = { png: true, lossy: true };
  expect(describeCompression(DEFAULT_IMAGE_SETTINGS, kinds)).toBe('品質 82% · PNG 256 色');
  expect(describeCompression(DEFAULT_IMAGE_SETTINGS, { png: false, lossy: true })).toBe('品質 82%');
  expect(describeCompression({ ...DEFAULT_IMAGE_SETTINGS, outputFormat: 'image/png', pngColors: null }, kinds)).toBe('PNG 無損');
  const webp = { ...DEFAULT_IMAGE_SETTINGS, outputFormat: 'image/webp' as const };
  expect(describeCompression(webp, kinds)).toBe('品質 82%');
  expect(describeCompression({ ...webp, webpLossless: true }, kinds)).toBe('WebP 無損');
  expect(describeCompression(webp, kinds, ['image/webp'])).toBe('WebP 無損');
  expect(describeCompression({ ...webp, targetBytes: 200 * 1024 }, kinds, ['image/webp'])).toBe('每張不超過 200.0 KB');
  expect(describeCompression({ ...DEFAULT_IMAGE_SETTINGS, targetBytes: 200 * 1024 }, kinds)).toBe('每張不超過 200.0 KB');
  expect(describeCompression({ ...DEFAULT_IMAGE_SETTINGS, outputFormat: 'image/bmp', targetBytes: 1 }, kinds)).toBe('不壓縮');
  expect(describeSize(start('調整圖片尺寸'))).toBe('最長邊 1920 px');
  expect(describeTurn(DEFAULT_IMAGE_SETTINGS)).toBe('維持原樣');
  expect(describeTurn({ ...DEFAULT_IMAGE_SETTINGS, cropRatio: '1:1', rotate: 270, flipH: true })).toBe('裁成 1:1 · 左轉 90° · 水平翻轉');
});
