/** PDF 規格最多用到 127 個位元組，再長的部分會被忽略。 */
const MAX_LENGTH = 127;
/** 比這個短的，用一般電腦就可能試出來。 */
const GOOD_LENGTH = 12;

/** 不能使用這個密碼的原因。中文與全形字在不同的 PDF 閱讀器算法不一，可能連自己都打不開，所以不收。 */
export function passwordProblem(password: string): string | null {
  if (!/^[\x21-\x7e]*$/.test(password)) return '密碼只能用半形的英文、數字與符號，不能有空格';
  if (password.length > MAX_LENGTH) return `密碼最多 ${MAX_LENGTH} 個字`;
  return null;
}

export const isWeakPassword = (password: string) => password.length < GOOD_LENGTH || /^\d+$/.test(password);
