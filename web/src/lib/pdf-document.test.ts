import { describe, expect, it } from 'vitest';
import type { Letter, LetterLook, PageContent, Shape } from './page-marks';
import { textOf, type Block, type Paragraph, type PageLink, type SourcePage } from './pdf-blocks';
import { readDocument, type DocumentOptions } from './pdf-document';
import { findParts } from './pdf-figures';
import { WIDE } from './pdf-text';

const A4 = { width: 595, height: 842 };
const look = (name = 'Arial', color = '#000000'): LetterLook => ({ font: { name }, color, outlined: false });
const PLAIN = look();
/** 從 `x` 開始寫一段字；中文寬度一個字級，其他一半。 */
function write(text: string, x: number, y: number, size = 10, style = PLAIN): Letter[] {
  let at = x;
  return Array.from(text).map((letter, index) => {
    const width = WIDE.test(letter) || letter === '\u3000' ? size : size / 2;
    at += width;
    return { text: letter, x: at - width, y, width, size, angle: 0, starts: index === 0, look: style };
  });
}
const box = (left: number, top: number, right: number, bottom: number, color: string | null = '#1a73e8', kind: Shape['kind'] = 'box'): Shape => ({ kind, left, top, right, bottom, color });
function source(letters: Letter[][], more: Partial<PageContent> & { links?: PageLink[]; size?: typeof A4 } = {}, page = 0): SourcePage {
  const { links = [], size = A4, ...lines } = more;
  const content: PageContent = { letters: letters.flat(), across: [], down: [], shapes: [], ...lines };
  return { content, size, links, parts: findParts(content, size, page) };
}
const KEEP: DocumentOptions = { pictures: true, breaks: false };
const read = (pages: SourcePage[], options: Partial<DocumentOptions> = {}) => readDocument(pages, { ...KEEP, ...options });
const blocksOf = async (page: SourcePage) => (await read([page])).sections[0]!.blocks;
const paragraphs = (blocks: readonly Block[]) => blocks.filter((block): block is Paragraph => block.kind === 'text');
const textsOf = (blocks: readonly Block[]) => paragraphs(blocks).map(({ runs }) => textOf(runs));
/** 每行 40 個字、寫滿 400 點的文章。 */
const FULL = '這是一段測試用的文章內容每一行都剛好寫滿四十個字然後才換到下一行繼續寫下去直到結束';
const line = (index: number) => Array.from(FULL.repeat(2)).slice(index % 7, (index % 7) + 40).join('');
const article = (count: number, x = 90, top = 100, from = 0) => Array.from({ length: count }, (_, index) => write(line(from + index), x, top + index * 18));

describe('paragraphs', () => {
  it('joins wrapped lines, keeps each look and finds the headings', async () => {
    const [heavy, red] = [look('Arial-Bold'), look('Arial', '#c00000')];
    const blocks = await blocksOf(source([
      write('一、專案目標', 90, 70, 16, heavy), ...article(2), write('重點：', 90, 136, 10, heavy), write('兩秒以內', 120, 136, 10, red), write('，詳見網站。', 160, 136),
      ...article(3, 90, 190),
    ], { links: [{ url: 'https://example.com/', left: 188, right: 210, top: 125, bottom: 140 }] }));
    const [heading, first, second] = paragraphs(blocks);
    expect(paragraphs(blocks)).toHaveLength(3);
    expect([heading!.level, first!.level]).toEqual([1, 0]);
    expect(textOf(first!.runs)).toBe(`${line(0)}${line(1)}重點：兩秒以內，詳見網站。`);
    expect(first!.runs.map(({ text, look: { bold, color, link } }) => [text.slice(-4), bold, color, link])).toEqual([
      [line(1).slice(-4), false, '#000000', null], ['重點：', true, '#000000', null], ['兩秒以內', false, '#c00000', null], ['，詳見', false, '#000000', null], ['網站', false, '#000000', 'https://example.com/'], ['。', false, '#000000', null],
    ]);
    expect(first!.pitch).toBeCloseTo(18);
    expect(second!.before).toBeGreaterThan(5);
  });

  it('hangs bullets and numbers, also when the dots are drawn', async () => {
    const dot = (y: number): Shape => ({ ...box(90, y - 5, 93, y - 2, '#000000'), kind: 'path' });
    const blocks = paragraphs(await blocksOf(source([
      write('• ', 90, 100), write(line(0).slice(0, 38), 110, 100), write('接著寫的第二行', 110, 118), write('• ', 90, 136), write('另外一件事', 110, 136),
      write('1.', 90, 172), write('先確認需求', 110, 172), write('2.', 90, 190), write('再簽約', 110, 190),
      write('畫出來的圓點', 110, 226), write('另一個圓點', 110, 244),
    ], { shapes: [dot(226), dot(244)] })));
    expect(blocks.map(({ bullet, runs }) => [bullet, textOf(runs).slice(-7)])).toEqual([
      ['•', '接著寫的第二行'], ['•', '另外一件事'], [null, '1.\t先確認需求'.slice(-7)], [null, '2.\t再簽約'], ['•', '畫出來的圓點'], ['•', '另一個圓點'],
    ]);
    for (const { indent, first } of blocks) expect([Math.round(indent + first), first < 0]).toEqual([blocks[0]!.indent + blocks[0]!.first, true]);
  });

  it('keeps blanks to fill in, wide gaps and small letters', async () => {
    const blocks = await blocksOf(source([
      write('簽名：', 90, 100), write('日期：', 240, 100), write('甲方\u3000\u3000\u3000乙方', 90, 130), write('H', 90, 160), write('2', 95, 162, 6), write('O', 98, 160), ...article(3, 90, 200),
    ], { across: [{ at: 101.5, from: 122, to: 220 }] }));
    const [sign, sides, water] = paragraphs(blocks);
    expect(sign!.runs.find(({ look: { underline } }) => underline)!.text).toMatch(/^\u00a0{20,}$/);
    expect(textOf(sides!.runs)).toBe('甲方\u3000\u3000\u3000乙方');
    expect(water!.runs.map(({ text, look: { raised } }) => [text, raised])).toEqual([['H', null], ['2', 'sub'], ['O', null]]);
  });

  it('turns the dots of a table of contents into a tab', async () => {
    const [first] = paragraphs(await blocksOf(source([write(`第一章 開始之前${'.'.repeat(60)}`, 90, 100), write('12', 480, 100), ...article(3, 90, 200)])));
    expect(textOf(first!.runs)).toBe('第一章 開始之前\t12');
    expect(first!.stops).toEqual([{ at: 400, right: true, dots: true }]);
  });

  it('gives a coloured box its colour, its thick edge and white text', async () => {
    const [note] = paragraphs(await blocksOf(source([write('注意：請提早通知客戶', 110, 120, 10, look('Arial', '#ffffff')), ...article(3, 90, 200)], { shapes: [box(90, 100, 490, 134, '#113355'), box(90, 100, 94, 134, '#ffaa00')] })));
    expect([note!.shade!.color, note!.shade!.accent!.color, note!.runs[0]!.look.color]).toEqual(['#113355', '#ffaa00', '#ffffff']);
  });

  it('draws no brace that spans several lines', async () => {
    const texts = textsOf(await blocksOf(source([write('{', 80, 150, 90), ...article(3)])));
    expect(texts.join('')).toBe(line(0) + line(1) + line(2));
  });
});

describe('layout', () => {
  it('puts a letterhead side by side and reads the columns of an article one after the other', async () => {
    const [head] = await blocksOf(source([write('示範股份有限公司', 90, 80), write('示範市範例路 1 號', 90, 98), write('service@example.com', 90, 116), write('請款單', 430, 88, 20), write('編號：A-12', 440, 107), ...article(6, 90, 200)]));
    expect(head!.kind).toBe('columns');
    expect(head!.kind === 'columns' && head!.cells.map(({ blocks }) => textsOf(blocks))).toEqual([['示範股份有限公司', '示範市範例路 1 號', 'service@example.com'], ['請款單', '編號：A-12']]);
    const half = (index: number) => line(index).slice(0, 20);
    const column = (x: number, from: number) => Array.from({ length: 8 }, (_, index) => write(half(from + index), x, 100 + index * 18));
    const flow = await blocksOf(source([...column(80, 0), ...column(310, 8)]));
    expect(textsOf(flow).join('')).toBe(Array.from({ length: 16 }, (_, index) => half(index)).join(''));
  });

  it('keeps the empty rows, the row heights and the spaces of a form', async () => {
    const [xs, ys] = [[90, 170, 330, 410, 490], [100, 126, 152, 192, 218]];
    const line = (at: number): Shape => box(90, at - 0.4, 490, at + 0.4, '#333333', 'line');
    const [form] = await blocksOf(source([write('姓名', 110, 117), write('性別', 350, 117), write('□ 男\u3000□ 女', 414, 117), write('生日', 110, 143), write('年', 200, 143), write('月', 230, 143), write('日', 260, 143)], {
      across: ys.map((at) => ({ at, from: 90, to: 490 })), down: xs.map((at) => ({ at, from: 100, to: 218 })), shapes: ys.map(line),
    }));
    expect(form!.kind).toBe('table');
    if (form!.kind !== 'table') return;
    expect(form!.cells.map((row) => row.map(({ runs }) => textOf(runs)))).toEqual([['姓名', '', '性別', '□ 男\u3000□ 女'], ['生日', '\u3000\u3000\u3000年\u3000\u3000月\u3000\u3000日', '', ''], ['', '', '', ''], ['', '', '', '']]);
    expect(form!.heights.map(Math.round)).toEqual([26, 26, 40, 26]);
    expect(form!.line).toBe('#333333');
  });

  it('joins a table that continues on the next page', async () => {
    const page = (rows: string[][], at: number, top: number) => source([
      ...rows.flatMap((row, index) => row.map((text, column) => write(text, [90, 200, 400][column]!, top + index * 20))), ...(at ? article(2, 90, 300) : article(3, 90, 60)),
    ], { across: rows.concat([[]]).map((_, index) => ({ at: top - 14 + index * 20, from: 86, to: 490 })), down: [86, 196, 396, 490].map((at) => ({ at, from: top - 14, to: top - 14 + rows.length * 20 })) }, at);
    const { sections } = await read([page([['日期', '摘要', '金額'], ['一', '電費', '1,200'], ['二', '水費', '300']], 0, 760), page([['日期', '摘要', '金額'], ['三', '房租', '9,000']], 1, 80)]);
    const tables = sections[0]!.blocks.filter((block) => block.kind === 'table');
    expect(tables.map(({ cells }) => cells.map((row) => textOf(row[1]!.runs)))).toEqual([['摘要', '電費', '水費', '房租']]);
  });
});

describe('pictures', () => {
  const photo = { ...box(150, 300, 400, 450, null, 'image'), pixels: 500, drawn: 7 };

  it('keeps pictures between the paragraphs, or leaves them out', async () => {
    const page = source([...article(3), ...article(3, 90, 500)], { shapes: [photo] });
    expect((await blocksOf(page)).map(({ kind }) => kind)).toEqual(['text', 'picture', 'text']);
    expect((await read([page], { pictures: false })).sections[0]!.blocks.map(({ kind }) => kind)).toEqual(['text', 'text']);
  });

  it('puts a photo behind the text written on it', async () => {
    const wide = { ...photo, left: 90, right: 490 };
    const [title] = paragraphs(await blocksOf(source([write('新人上手手冊給第一天報到的同事讀完大約十五分鐘', 110, 400, 14, look('Arial', '#ffffff')), ...article(4, 90, 500)], { shapes: [wide] })));
    expect(title!.behind.map(({ figure: { left, labels } }) => [left, labels])).toEqual([[90, false]]);
    expect(title!.runs[0]!.look.color).toBe('#ffffff');
  });

  it('uses the whole page when the page is one picture, cannot be read or is too large for Word', async () => {
    const scan = source([], { shapes: [{ ...photo, left: 0, top: 0, right: 595, bottom: 842 }] });
    const garbled = source([write('\ue001\ue002\ue003\ue004'.repeat(10), 90, 100, 10, look('Broken'))]);
    const large = source([write('大張的海報', 90, 100)], { size: { width: 2000, height: 3000 } });
    const { sections, asPicture, oversized } = await read([scan, garbled, large]);
    expect(sections.map(({ size, blocks }) => [size.width, blocks.map(({ kind }) => kind)])).toEqual([[595, ['cover', 'cover']], [2000, ['cover']]]);
    expect([asPicture, oversized]).toEqual([[1], [2]]);
    // 不留圖片時，讀不懂的頁還是要放圖，不然什麼都沒有。
    expect((await read([garbled], { pictures: false })).asPicture).toEqual([0]);
  });
});

describe('several pages', () => {
  const page = (at: number, count = 38) => source([write('示範股份有限公司', 410, 40), ...article(count, 90, 90, at), write(`第 ${at + 3} 頁，共 3 頁`, 260, 810)], {}, at);

  it('moves what every page repeats to the header and footer, with real page numbers', async () => {
    const { sections, header, footer, firstNumber } = await read([page(0), page(1), page(2)]);
    expect(header.map(({ runs, align }) => [textOf(runs), align])).toEqual([['示範股份有限公司', 'right']]);
    expect(footer[0]!.runs.map(({ text, field }) => [text, field])).toEqual([['第 ', undefined], ['3', 'page'], [' 頁，共 ', undefined], ['3', 'pages'], [' 頁', undefined]]);
    expect(firstNumber).toBe(3);
    expect(textsOf(sections[0]!.blocks).join('')).not.toContain('示範股份');
  });

  it('starts a new page only where the author did, or on every page when asked', async () => {
    const starts = async (breaks: boolean) => (await read([page(0, 10), page(1), page(2)], { breaks })).sections[0]!.blocks.filter(({ newPage }) => newPage).length;
    expect([await starts(false), await starts(true)]).toEqual([1, 2]);
  });

  it('stops when the user leaves', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(readDocument([page(0)], KEEP, controller.signal)).rejects.toThrow();
  });
});
