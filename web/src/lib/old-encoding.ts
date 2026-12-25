/** 早期軟體直接用當地編碼存歌名，卻註明是英文，播放器就會顯示成一串「¤Ñ¤Ñ」。 */
export const OLD_ENCODINGS = [
  { id: 'big5', label: '繁體中文（Big5）' },
  { id: 'gb18030', label: '簡體中文（GBK）' },
  { id: 'shift_jis', label: '日文（Shift JIS）' },
  { id: 'euc-kr', label: '韓文（EUC-KR）' },
] as const;
export type OldEncoding = (typeof OLD_ENCODINGS)[number]['id'];

/** 把被當成英文的文字用原本的編碼重讀一次；讀不通就是 null。 */
export function rereadText(text: string, encoding: OldEncoding): string | null {
  if (!looksGarbled(text)) return null;
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(Uint8Array.from(text, (char) => char.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** 全部都在英文編碼的範圍內，而且帶符號的字母特別多；「Björk」「Beyoncé」只有一個，不算。 */
export function looksGarbled(text: string): boolean {
  if (/[^\0-\xff]/.test(text)) return false;
  const odd = text.match(/[\x80-\xff]/g)?.length ?? 0;
  return odd >= 2 && odd >= text.replace(/\s/g, '').length * 0.3;
}

/** 每種編碼最常用的字放在固定的範圍；猜錯編碼時會落在罕用字或符號。 */
const COMMON: Record<OldEncoding, (text: string) => number> = {
  big5: (text) => pairs(text).filter(([first, second]) => first >= 0xa4 && first <= 0xc6 && (second <= 0x7e || second >= 0xa1)).length,
  gb18030: (text) => pairs(text).filter(([first, second]) => first >= 0xb0 && first <= 0xd7 && second >= 0xa1).length,
  shift_jis: (text) => pairs(text).filter(([first, second]) => first === 0x82 || first === 0x83 || (first >= 0x88 && first <= 0x97 && second >= 0x40)).length,
  'euc-kr': (text) => pairs(text).filter(([first, second]) => first >= 0xb0 && first <= 0xc8 && second >= 0xa1).length,
};

/** 兩個位元組一組，英文單獨略過。 */
function pairs(text: string): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (let at = 0; at < text.length; at++) {
    if (text.charCodeAt(at) < 0x80) continue;
    found.push([text.charCodeAt(at), text.charCodeAt(at + 1) || 0]);
    at++;
  }
  return found;
}

/** 猜最可能的編碼：全部讀得通，而且常用字最多；一樣多時照列出的順序。 */
export function guessEncoding(texts: readonly string[]): OldEncoding {
  const garbled = texts.filter(looksGarbled);
  let best: { id: OldEncoding; score: number } = { id: 'big5', score: -1 };
  for (const { id } of OLD_ENCODINGS) {
    const total = garbled.reduce((sum, text) => sum + pairs(text).length, 0) || 1;
    const readable = garbled.filter((text) => rereadText(text, id) !== null).length;
    const score = readable / (garbled.length || 1) + garbled.reduce((sum, text) => sum + COMMON[id](text), 0) / total;
    if (score > best.score + 0.001) best = { id, score };
  }
  return best.id;
}
