// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { FormNote } from './FormNote';

afterEach(cleanup);
const file = (name: string, signed: boolean, hasForm: boolean) => ({ name, signed, hasForm });
const shown = (...files: ReturnType<typeof file>[]) => {
  const { container } = render(<FormNote files={files} />);
  return container.textContent;
};

it('says what happens to forms and signatures, naming the file when there is one', () => {
  expect(shown(file('a.pdf', false, false))).toBe('');
  expect(shown(file('a.pdf', false, false), file('b.pdf', false, true))).toBe('b.pdf 有可以填寫的欄位，填好的內容會固定在頁面上，不能再改。');
  expect(shown(file('a.pdf', true, true), file('b.pdf', false, true), file('c.pdf', false, true)))
    .toBe('a.pdf 有數位簽章，放進新的檔案後會失效，只剩下圖樣。2 份 PDF 有可以填寫的欄位，填好的內容會固定在頁面上，不能再改。');
  expect(screen.queryAllByRole('alert')).toEqual([]);
});
