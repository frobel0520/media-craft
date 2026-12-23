import { expect, it } from 'vitest';
import { errorMessage } from './error-message';

it('shows our own explanations and hides messages from the browser', () => {
  expect(errorMessage(new Error('圖片太大，最多 3,600 萬像素'), '請重試')).toBe('圖片太大，最多 3,600 萬像素');
  expect(errorMessage(new Error('EncodingError: codec reclaimed'), '請重試')).toBe('請重試');
  expect(errorMessage('not an error', '請重試')).toBe('請重試');
});
