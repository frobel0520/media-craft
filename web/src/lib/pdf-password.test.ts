import { expect, it } from 'vitest';
import { isWeakPassword, passwordProblem } from './pdf-password';

it('accepts only what every PDF reader handles the same way', () => {
  expect(passwordProblem('')).toBeNull();
  expect(passwordProblem('Abc-123_!~')).toBeNull();
  for (const password of ['密碼123', 'ＡＢＣ１２３', 'two words', 'tail ', 'café', '🔒']) {
    expect(passwordProblem(password), password).toBe('密碼只能用半形的英文、數字與符號，不能有空格');
  }
  expect(passwordProblem('a'.repeat(127))).toBeNull();
  expect(passwordProblem('a'.repeat(128))).toBe('密碼最多 127 個字');
});

it('points out short and digits-only passwords', () => {
  expect(['abc123', '19900101', '0912345678901234', 'correct-horse7'].map(isWeakPassword)).toEqual([true, true, true, false]);
});
