import { describe, expect, it } from 'vitest';
import { degrees, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString } from 'pdf-lib';
import { keepBookmarks, readBookmarks, showBookmarks, showsBookmarks, sortBookmarks, topOf, writeBookmarks, type Bookmark } from './pdf-bookmarks';
import { arrangePdf, composePdf, splitPdf } from './pdf-files';
import { listAnnotations } from './pdf-widgets';

const name = (value: string) => PDFName.of(value);
const top = ['XYZ', 0, 200, null];
const mark = (title: string, page: number | null, level = 0, more: Partial<Bookmark> = {}): Bookmark => ({ title, page, level, open: true, view: top, ...more });

async function book(widths: number[], marks: Bookmark[], change: (document: PDFDocument) => void = () => undefined, fileName = 'book.pdf') {
  const document = await PDFDocument.create();
  for (const width of widths) document.addPage([width, 200]);
  writeBookmarks(document, marks);
  change(document);
  return new File([new Uint8Array(await document.save())], fileName, { type: 'application/pdf' });
}
const outline = async (buffer: ArrayBuffer) => readBookmarks(await PDFDocument.load(buffer)).map(({ title, page, level }) => `${'  '.repeat(level)}${title} ${page === null ? '-' : page + 1}`);

const CHAPTERS = [mark('封面', 0), mark('第一章', 1), mark('1.1', 1, 1), mark('1.2', 2, 1), mark('第二章', 3), mark('2.1', 4, 1)];

describe('PDF bookmarks', () => {
  it('writes the tree the way readers expect and reads it back', async () => {
    const marks = [
      mark('第一章 緒論', 0, 0, { open: false, color: [1, 0, 0], style: 2 }), mark('Section (1)', 1, 1, { view: ['FitH', 120] }), mark('細節', 1, 2),
      mark('網站', null, 0, { view: ['XYZ', null, null, null], uri: 'https://example.com/a(b)' }),
    ];
    const document = await PDFDocument.load(await (await book([100, 110], marks)).arrayBuffer());
    expect(readBookmarks(document)).toEqual(marks);
    const root = document.catalog.lookup(name('Outlines'), PDFDict);
    const first = root.lookup(name('First'), PDFDict);
    // 收起來的用負數記底下有幾個；最上層只算看得到的。
    expect([root, first].map((each) => each.lookup(name('Count'), PDFNumber).asNumber())).toEqual([2, -2]);
    expect(first.get(name('Next'))).toBe(root.get(name('Last')));
    expect(first.lookup(name('First'), PDFDict).lookup(name('Parent'))).toBe(first);
  });

  it('follows named destinations, page numbers and actions, and survives a loop', async () => {
    const file = await book([100, 110, 120], [], (document) => {
      const { context, catalog } = document;
      const [a, b, c] = document.getPages().map(({ ref }) => ref);
      const names = context.obj({ Kids: [context.register(context.obj({ Names: [PDFString.of('chap'), context.obj({ D: [b, 'Fit'] })] }))] });
      catalog.set(name('Names'), context.obj({ Dests: names }));
      catalog.set(name('Dests'), context.obj({ old: [c, 'XYZ', 0, 9, 0] }));
      const refs = Array.from({ length: 5 }, () => context.nextRef());
      const items = [
        { Dest: PDFString.of('chap') }, { Dest: name('old') }, { Dest: context.obj([0, 'Fit']) }, { A: context.obj({ S: 'GoTo', D: context.obj([a, 'Fit']) }) }, { Dest: PDFString.of('missing') },
      ];
      // 最後一個指回第一個。
      items.forEach((item, index) => context.assign(refs[index]!, context.obj({ ...item, Title: PDFHexString.fromText(`第 ${index}\n項`), Next: refs[(index + 1) % 5]! })));
      catalog.set(name('Outlines'), context.obj({ First: refs[0]! }));
    });
    const found = readBookmarks(await PDFDocument.load(await file.arrayBuffer()));
    expect(found.map(({ title, page }) => [title, page])).toEqual([['第 0 項', 1], ['第 1 項', 2], ['第 2 項', 0], ['第 3 項', 0], ['第 4 項', null]]);
    expect(found[1]!.view).toEqual(['XYZ', 0, 9, 0]);
  });

  it('keeps a chapter whose own page is gone when a section below it is still there', () => {
    const place = (page: number) => ({ 2: 0, 4: 1 })[page];
    expect(keepBookmarks([...CHAPTERS, mark('附錄', null)], place, false).map(({ title, page, level }) => [title, page, level]))
      .toEqual([['第一章', 0, 0], ['1.2', 0, 1], ['第二章', 1, 0], ['2.1', 1, 1]]);
  });

  it('moves chapters together with their sections when pages change places', () => {
    const moved = [mark('B', 3), mark('B.2', 5, 1), mark('B.1', 4, 1), mark('沒有頁面', null), mark('A', 0)];
    expect(sortBookmarks(moved).map(({ title }) => title)).toEqual(['A', 'B', 'B.1', 'B.2', '沒有頁面']);
  });

  it('points at the corner that is shown on top, also on turned pages', async () => {
    const document = await PDFDocument.create();
    const corners = [0, 90, 180, 270].map((turn) => {
      const page = document.addPage([300, 200]);
      page.setRotation(degrees(turn));
      return topOf(page).slice(1, 3);
    });
    expect(corners).toEqual([[0, 200], [0, 0], [300, 0], [300, 200]]);
  });
});

describe('bookmarks and links when pages are copied', () => {
  it('merges the bookmarks of every file and can put each file under its own name', async () => {
    const a = await book([100, 110, 120, 130, 140], CHAPTERS, showBookmarks, '課本.pdf');
    const b = await book([150], [], undefined, '附錄.v2.pdf');
    const inputs = [{ file: b, range: '' }, { file: a, range: '2-4' }];
    const plain = await composePdf(inputs);
    expect(await outline(plain.buffer)).toEqual(['第一章 2', '  1.1 2', '  1.2 3', '第二章 4']);
    expect(showsBookmarks(await PDFDocument.load(plain.buffer))).toBe(true);
    const titled = await composePdf(inputs, { titles: true, even: true });
    expect(await outline(titled.buffer)).toEqual(['附錄.v2 1', '課本 3', '  第一章 3', '    1.1 3', '    1.2 4', '  第二章 5']);
    const none = await PDFDocument.load((await composePdf([{ file: b, range: '' }])).buffer);
    expect(none.catalog.has(name('Outlines')) || showsBookmarks(none)).toBe(false);
  });

  it('gives every part its own bookmarks and follows pages that were rearranged', async () => {
    const a = await book([100, 110, 120, 130, 140], CHAPTERS);
    const parts = await splitPdf(a, [{ first: 0, last: 2 }, { first: 3, last: 4 }], () => undefined);
    expect(await Promise.all(parts.map(outline))).toEqual([['封面 1', '第一章 2', '  1.1 2', '  1.2 3'], ['第二章 1', '  2.1 2']]);
    const b = await book([200], [mark('另一份', 0)]);
    const order = [[0, 3], [0, 4], [1, 0], [0, 1], [0, 1]] as const;
    const mixed = await arrangePdf([a, b], order.map(([file, page]) => ({ file, page, turn: 0 })));
    expect(await outline(mixed.buffer)).toEqual(['第二章 1', '  2.1 2', '另一份 3', '第一章 4', '  1.1 4']);
  });

  it('keeps links to websites and to pages that are still there, and never brings another page along', async () => {
    const file = await book([100, 110, 120], [], (document) => {
      const { context } = document;
      const [first, second, third] = document.getPages();
      const link = (more: Record<string, unknown>) => context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [1, 2, 3, 4], ...more } as never));
      const secret = context.register(context.obj({ Secret: PDFString.of('do not copy') }));
      first!.node.set(name('Annots'), context.obj([
        link({ A: context.obj({ S: 'URI', URI: PDFString.of('https://example.com/') }), PA: secret, P: first!.ref }),
        link({ Dest: context.obj([second!.ref, 'XYZ', 5, 6, 0]) }), link({ A: context.obj({ S: 'GoTo', D: context.obj([third!.ref, 'Fit']) }) }),
        link({ A: context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert(1)') }) }), link({ A: context.obj({ S: 'Launch', F: PDFString.of('a.exe') }) }),
        context.register(context.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [1, 2, 3, 4] })),
      ]));
    });
    const { buffer } = await arrangePdf([file], [0, 1, 0].map((page) => ({ file: 0, page, turn: 0 as const })));
    const output = await PDFDocument.load(buffer);
    const pages = output.getPages();
    const lists = pages.map(listAnnotations);
    expect(lists.map((each) => each.length)).toEqual([3, 0, 3]);
    // 同一頁放兩次，連結與註解各有一份。
    expect(new Set([...lists[0]!, ...lists[2]!].map(({ entry }) => entry)).size).toBe(6);
    expect(lists[2]![0]!.dict.lookup(name('A'), PDFDict).lookup(name('URI'), PDFString).asString()).toBe('https://example.com/');
    expect(lists[2]![1]!.dict.lookup(name('Dest'), PDFArray).asArray().map(String)).toEqual([String(pages[1]!.ref), '/XYZ', '5', '6', '0']);
    expect(output.context.enumerateIndirectObjects().map(([, object]) => String(object)).join('\n')).not.toMatch(/Secret|JavaScript|Launch/);
  });
});
