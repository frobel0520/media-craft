/** 字幕檔的文字編碼。舊的檔案不會註明，要從內容猜。 */
export const SUBTITLE_ENCODINGS = [
  { id: 'utf-8', label: 'UTF-8' },
  { id: 'big5', label: '繁體中文（Big5）' },
  { id: 'gb18030', label: '簡體中文（GBK）' },
  { id: 'shift_jis', label: '日文（Shift JIS）' },
  { id: 'euc-kr', label: '韓文（EUC-KR）' },
  { id: 'windows-1252', label: '西歐語言（Windows-1252）' },
  { id: 'utf-16le', label: 'UTF-16' },
  { id: 'utf-16be', label: 'UTF-16（位元組順序相反）' },
] as const;
export type SubtitleEncoding = (typeof SUBTITLE_ENCODINGS)[number]['id'];

export const encodingLabel = (encoding: SubtitleEncoding) => SUBTITLE_ENCODINGS.find(({ id }) => id === encoding)!.label;

/** 猜最可能的編碼。 */
export function guessSubtitleEncoding(bytes: Uint8Array): SubtitleEncoding {
  const [first, second] = bytes;
  if (first === 0xff && second === 0xfe) return 'utf-16le';
  if (first === 0xfe && second === 0xff) return 'utf-16be';
  // 時間與換行在 UTF-16 裡有一半是 0，其他編碼不會有。
  const zeros = [0, 0];
  bytes.forEach((byte, index) => { if (!byte) zeros[index % 2]!++; });
  if (zeros[0]! + zeros[1]! > bytes.length * 0.1) return zeros[1]! > zeros[0]! ? 'utf-16le' : 'utf-16be';

  // 大部分讀得通、只壞掉幾個字的，仍然是 UTF-8。
  let [good, bad] = [0, 0];
  for (const letter of new TextDecoder().decode(bytes)) if (letter === '\uFFFD') bad++; else if (letter > '\x7f') good++;
  if (bad * 20 <= good) return 'utf-8';

  // 西歐語言的帶符號字母是一個位元組，前後都是一般字母；中日韓是兩個一組。
  let [high, lone, low] = [0, 0, 0];
  for (let index = 0; index < bytes.length; index++) {
    if (bytes[index]! < 0x80) continue;
    high++;
    if (!(bytes[index - 1]! >= 0x80) && !(bytes[index + 1]! >= 0x80)) lone++;
    if (bytes[index]! < 0xa1) low++;
  }
  if (lone > high * 0.85) return 'windows-1252';
  // 日文假名的第一個位元組是 82、83；Big5 與簡體、韓文的常用字都不會用到 A1 以下。
  if (low > high * 0.15) return 'shift_jis';
  let [pairs, ascii, late] = [0, 0, 0];
  for (let index = 0; index < bytes.length; index++) {
    const lead = bytes[index]!;
    if (lead < 0x80) continue;
    const trail = bytes[++index] ?? 0;
    // A1 到 A3 是標點，每一種編碼都有。
    if (lead < 0xa4) continue;
    pairs++;
    if (trail < 0x80) ascii++;
    if (lead > 0xc8) late++;
  }
  // Big5 的第二個位元組有一半落在英文的範圍，簡體與韓文的常用字都不會。
  if (ascii > pairs * 0.1) return 'big5';
  return late > pairs * 0.1 ? 'gb18030' : 'euc-kr';
}

let western: Map<string, number> | undefined;
/** 用西歐編碼讀錯、又存成 UTF-8 的亂碼（「§A¦n」），換回原本的位元組；不是這種亂碼就是 null。 */
function originalBytes(text: string): Uint8Array | null {
  const letters = text.replace(/[\d\s:,.<>[\]-]/g, '');
  const odd = letters.match(/[^\0-\x7f]/g)?.length ?? 0;
  if (odd < 2 || odd < letters.length * 0.25) return null;
  western ??= new Map(Array.from(new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 256 }, (_, byte) => byte)), (letter, byte) => [letter, byte]));
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) {
    const byte = western.get(text[index]!) ?? text.charCodeAt(index);
    if (byte > 0xff) return null;
    bytes[index] = byte;
  }
  return bytes;
}

export interface DecodedSubtitles {
  text: string;
  encoding: SubtitleEncoding;
  /** 亂碼已經存進檔案裡，這裡把它還原。 */
  rescued: boolean;
}

/** 把字幕檔讀成文字；`encoding` 沒給就自動判斷。 */
export function decodeSubtitles(bytes: Uint8Array, encoding?: SubtitleEncoding): DecodedSubtitles {
  const guessed = guessSubtitleEncoding(bytes);
  if (guessed === 'utf-8' && encoding !== 'utf-8') {
    const text = new TextDecoder().decode(bytes);
    const original = originalBytes(text);
    if (original) {
      const real = encoding ?? guessSubtitleEncoding(original);
      if (real !== 'windows-1252') return { text: new TextDecoder(real).decode(original), encoding: real, rescued: true };
    }
    if (!encoding) return { text, encoding: 'utf-8', rescued: false };
  }
  const used = encoding ?? guessed;
  return { text: new TextDecoder(used).decode(bytes), encoding: used, rescued: false };
}
