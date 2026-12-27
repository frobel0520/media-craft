import { describe, expect, it } from 'vitest';
import { clean, looksGarbled, readPage, textName, toText, type TextOptions, type TextPiece } from './pdf-text';

const A4 = { width: 595, height: 842 };
const JOIN: TextOptions = { join: true, mark: false, trim: false };

/** 一般橫排的一段字；中文寬度一個字級，其他一半。 */
function at(x: number, y: number, text: string, size = 12, angle = 0): TextPiece {
  const width = [...text].reduce((sum, letter) => sum + (letter.charCodeAt(0) > 0x2e7f ? size : size / 2), 0);
  return { text, x, y, width, size, angle };
}
const lines = (x: number, y: number, texts: readonly string[], size = 12, step = 18) => texts.map((text, index) => at(x, y + index * step, text, size));
const read = (pieces: TextPiece[], options: Partial<TextOptions> = {}, size = A4) => toText([readPage(pieces, size)], [1], { ...JOIN, ...options });
/** `count` 個不同的中文字。 */
const words = (count: number, from = 0x4e00) => String.fromCharCode(...Array.from({ length: count }, (_, index) => from + index));

describe('putting a page into reading order', () => {
  it('joins pieces of one line and adds a space only where there is a gap', () => {
    expect(read([at(50, 100, 'Hel'), at(68, 100, 'lo'), at(83, 100, 'world'), at(50, 200, '中'), at(62, 200, '文'), at(78, 200, '字')])).toBe('Hello world\n\n中文字');
  });

  it('keeps the cells of a table apart with tabs, one row per line', () => {
    const table = [['區域', '長度', '備註'], ['河濱', '18.5', '假日較多'], ['市中心', '7.2', '通勤為主']];
    expect(read(table.flatMap((row, y) => row.map((text, x) => at(50 + x * 150, 100 + y * 20, text))))).toBe(table.map((row) => row.join('\t')).join('\n'));
  });

  it('reads two columns one after the other, below a title that spans both', () => {
    const [left, right] = [words(80), words(80, 0x5e00)];
    const rows = (text: string) => text.match(/.{20}/gu)!;
    const pieces = [at(150, 60, '橫跨兩欄的標題一共十五個字啊啊', 20), ...rows(left).flatMap((text, index) => [at(50, 120 + index * 18, text), at(310, 120 + index * 18, rows(right)[index]!)])];
    expect(read(pieces)).toBe(`橫跨兩欄的標題一共十五個字啊啊\n\n${left}${right}`);
  });

  it('reads a column that has a picture with labels in it', () => {
    const left = Array.from({ length: 12 }, (_, index) => at(50, 100 + index * 18, words(20, 0x4e00 + index * 20)));
    const right = [at(340, 100, 'A'), at(420, 100, 'B'), at(380, 118, 'C'), ...Array.from({ length: 5 }, (_, index) => at(310, 200 + index * 18, words(20, 0x6e00 + index * 20)))];
    expect(read([...left, ...right]).startsWith(words(240))).toBe(true);
  });

  it('reads vertical text from right to left, whether it is turned or stacked letter by letter', () => {
    const [first, second] = [words(20), words(8, 0x5e00)];
    const turned = [at(500, 60, first, 14, 90), at(472, 60, second, 14, 90)];
    const stacked = [first, second].flatMap((text, column) => [...text].map((letter, row) => at(500 - column * 28, 74 + row * 14, letter, 14)));
    for (const pieces of [turned, stacked]) expect(read(pieces, {}, { width: 595, height: 360 })).toBe(first + second);
  });

  it('does not take short stacked labels or a grid for vertical text', () => {
    expect(read([at(50, 100, '姓名'), at(50, 118, '電話'), at(50, 136, '甲'), at(50, 154, '乙')])).toBe('姓名\n電話\n甲\n乙');
    const grid = ['一二三', '四五六', '七八九'];
    expect(read(grid.flatMap((row, y) => [...row].map((letter, x) => at(50 + x * 12, 100 + y * 14, letter))))).toBe('一二三\n四五六\n七八九');
  });

  it('puts slanted text such as a watermark last', () => {
    expect(read([at(200, 400, '機密', 60, -45), at(50, 100, '內文')])).toBe('內文\n\n機密');
  });

  it('drops text that is drawn twice to look bold', () => {
    expect(read([at(50, 100, '重點'), at(50.4, 100, '重點'), at(74, 100, '說明')])).toBe('重點說明');
  });

  it('replaces look-alike radicals and ligatures, and drops invisible characters', () => {
    expect(read([at(50, 100, '⽂⼀⾏⻑ ﬁle\u200b')])).toBe('文一行長 file');
  });
});

describe('joining wrapped lines', () => {
  const full = words(40);

  it('joins a sentence that ran to the edge and keeps short lines apart', () => {
    expect(read(lines(50, 100, [full, '寫到這裡。', '下一段。']))).toBe(`${full}寫到這裡。\n下一段。`);
    expect(read(lines(50, 100, [full, '寫到這裡。']), { join: false })).toBe(`${full}\n寫到這裡。`);
  });

  it('starts a new paragraph at an indent, a list item, a gap or another size', () => {
    expect(read([...lines(50, 100, [full]), at(74, 118, '縮排的一段')])).toBe(`${full}\n縮排的一段`);
    expect(read(lines(50, 100, [full, '2. 第二項', '（三）第三項', '• 第四項']))).toBe(`${full}\n2. 第二項\n（三）第三項\n• 第四項`);
    expect(read([...lines(50, 100, [full, full]), at(50, 160, '隔得遠')])).toBe(`${full}${full}\n\n隔得遠`);
    expect(read([at(50, 100, full), at(50, 118, '小字', 8)])).toBe(`${full}\n小字`);
  });

  it('puts a space between English lines and removes the hyphen of a split word', () => {
    const line = 'This sentence is long enough to reach the end of the hyphen';
    expect(read(lines(50, 100, [`${line}-`, 'ated line and goes on', 'New']))).toBe(`${line}ated line and goes on\nNew`);
    expect(read(lines(50, 100, [`${line}s`, 'and goes on until it stops']))).toBe(`${line}s and goes on until it stops`);
    expect(read(lines(50, 100, [`${line} Trace-`, 'Monkey']))).toBe(`${line} Trace-Monkey`);
  });

  it('continues across pages unless the pages are marked or not next to each other', () => {
    const pages = [readPage(lines(50, 100, [full, full]), A4), readPage(lines(50, 100, ['接著寫。', '新的一段。']), A4)];
    expect(toText(pages, [1, 2], JOIN)).toBe(`${full}${full}接著寫。\n新的一段。`);
    expect(toText(pages, [1, 3], JOIN)).toBe(`${full}${full}\n\n接著寫。\n新的一段。`);
    expect(toText(pages, [1, 2], { ...JOIN, mark: true })).toBe(`【第 1 頁】\n${full}${full}\n\n【第 2 頁】\n接著寫。\n新的一段。`);
  });
});

it('removes headers, footers and page numbers that repeat, and nothing else', () => {
  const pages = [1, 2, 3].map((page) => readPage([at(50, 40, '年度報告'), at(50, 300, '合計'), at(50, 400, `內文 ${page}`), at(280, 810, `第 ${page} 頁`)], A4));
  expect(toText(pages, [1, 2, 3], { ...JOIN, trim: true })).toBe('合計\n\n內文 1\n\n合計\n\n內文 2\n\n合計\n\n內文 3');
  expect(toText(pages.slice(0, 2), [1, 2], { ...JOIN, trim: true })).toContain('年度報告');
});

it('gives nothing for a page without text', () => {
  expect(readPage([at(50, 100, '  '), { ...at(50, 100, '字'), size: 0 }], A4).lines).toEqual([]);
  expect(toText([readPage([], A4)], [1], JOIN)).toBe('');
});

it('joins the second line of a list item whose mark stands far to the left', () => {
  const item = [at(50, 100, '•'), at(80, 100, words(35)), at(80, 118, '接下來的第二行'), at(50, 136, '•'), at(80, 136, '另一項')];
  expect(read(item)).toBe(`• ${words(35)}接下來的第二行\n• 另一項`);
  // 「o.x」是縮寫，不是編號。
  expect(read([at(50, 100, `see ${'word '.repeat(15)}and`), at(50, 118, 'o.x for the rest')])).toContain('and o.x for');
});

it('tells symbols from text, numbers and dotted lines', () => {
  const page = (text: string) => readPage([at(50, 100, text)], A4);
  expect(looksGarbled(page('!" #$ %& \'( )*+ ,-./ :;< =>? @[ ]^_ `{|}'))).toBe(true);
  expect(looksGarbled(page('1,240 85.3% 2,046 7.2 18.5 3,210 5,875 12.5% 4.0 99.9%'))).toBe(false);
  expect(looksGarbled(page('第一章 .................................... 3'))).toBe(false);
  // 用部首代替的字，以及要打勾的格子。
  expect(looksGarbled(page('⼥⼈⽉⽇⽔⽕⼭⽥⽊⾦⼟⼿⾜⾞⾨□男□女□是□否□有□無□日□夜'))).toBe(false);
  // 字型的編號被當成好幾國的字母。
  expect(looksGarbled(page('\u0531\u0621\u0905\u0e01\u10a0\u1100abc'))).toBe(true);
});

it('names the text file after the PDF', () => {
  expect([textName('報告.PDF'), textName('報告')]).toEqual(['報告.txt', '報告.txt']);
});

it('reads the joined letters of old TeX files', () => {
  expect(clean('signi\u001cer, su\u001ece, \u0010call\u0011')).toBe('signifier, suffice, “call”');
});
