import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { setBookmarks } from './pdf-bookmark-edit';
import { fromHeadings, fromToc, insertRow, moveRow, parseToc, removeRow, shiftRow, splitByBookmarks, toRows, type BookmarkRow } from './pdf-bookmark-list';
import { readBookmarks, showsBookmarks, writeBookmarks, type Bookmark } from './pdf-bookmarks';

let id = 0;
const newId = () => ++id;
const row = (title: string, page: number | null, level = 0): BookmarkRow => ({ id: newId(), title, page, level, open: true });
const BOOK = () => [row('一', 0), row('1.1', 0, 1), row('1.1.1', 1, 2), row('1.2', 2, 1), row('二', 5), row('2.1', 6, 1)];
const show = (rows: readonly BookmarkRow[] | null) => rows?.map(({ title, level }) => `${'-'.repeat(level)}${title}`).join(' ') ?? null;

describe('bookmark list', () => {
  it('moves a bookmark in, out, up and down together with everything below it', () => {
    const rows = BOOK();
    expect(show(shiftRow(rows, 4, 1))).toBe('一 -1.1 --1.1.1 -1.2 -二 --2.1');
    expect(show(shiftRow(rows, 1, -1))).toBe('一 1.1 -1.1.1 -1.2 二 -2.1');
    expect([shiftRow(rows, 0, 1), shiftRow(rows, 1, 1), shiftRow(rows, 0, -1)]).toEqual([null, null, null]);
    expect(show(moveRow(rows, 1, 1))).toBe('一 -1.2 -1.1 --1.1.1 二 -2.1');
    expect(show(moveRow(rows, 4, -1))).toBe('二 -2.1 一 -1.1 --1.1.1 -1.2');
    expect([moveRow(rows, 1, -1), moveRow(rows, 3, 1), moveRow(rows, 4, 1)]).toEqual([null, null, null]);
    expect(show(removeRow(rows, 1))).toBe('一 -1.1.1 -1.2 二 -2.1');
    expect(show(removeRow(rows, 0))).toBe('1.1 -1.1.1 1.2 二 -2.1');
  });

  it('puts a new bookmark where its page belongs, on the level of its neighbours', () => {
    const add = (rows: BookmarkRow[], page: number, top?: number) => show(insertRow(rows, { id: newId(), title: '新', open: true, page, top }));
    expect(add(BOOK(), 3)).toBe('一 -1.1 --1.1.1 -1.2 -新 二 -2.1');
    expect(add([row('一', 0), row('1.1', 4, 1)], 2)).toBe('一 -新 -1.1');
    expect(add([], 7)).toBe('新');
    expect(add([row('網站', null), row('一', 3)], 0)).toBe('網站 新 一');
    // 同一頁的照上下順序。
    expect(add([{ ...row('上', 0), top: 100 }, { ...row('下', 0), top: 500 }], 0, 300)).toBe('上 新 下');
  });

  it('reads a pasted table of contents, by indentation or by numbering', () => {
    expect(parseToc('第一章 緒論 ........ 1\n　　1.1 研究背景…… 1\n\n　　1.2 目的\t３\n第二章 文獻 第 12 頁\n參考文獻 p. 20')).toEqual([
      { title: '第一章 緒論', page: 1, level: 0 }, { title: '1.1 研究背景', page: 1, level: 1 }, { title: '1.2 目的', page: 3, level: 1 },
      { title: '第二章 文獻', page: 12, level: 0 }, { title: '參考文獻', page: 20, level: 0 },
    ]);
    expect(parseToc('Chapter 1 Intro 1\n1.1 Why 2\n1.1.1 Deep 3\nChapter 2 End 9').map(({ title, level }) => [title, level]))
      .toEqual([['Chapter 1 Intro', 0], ['1.1 Why', 1], ['1.1.1 Deep', 2], ['Chapter 2 End', 0]]);
    // 前言的羅馬數字不是頁碼；年份前面沒有空白或點點，也不是。
    expect(parseToc('序 ........ iii\n回顧2024').map(({ title, page }) => [title, page])).toEqual([['序', null], ['回顧2024', null]]);
  });

  it('turns printed page numbers into pages of the file', () => {
    const lines = parseToc('第一篇\n第一章 1\n第二章 5\n附錄');
    const { rows, outside } = fromToc(lines, 3, 10, newId);
    expect(rows.map(({ title, page }) => [title, page])).toEqual([['第一篇', 2], ['第一章', 2], ['第二章', 6], ['附錄', 6]]);
    expect(outside).toBe(0);
    expect(fromToc(lines, 7, 10, newId).outside).toBe(1);
  });

  it('splits at the bookmarks of the chosen levels', () => {
    const marks = BOOK().map(({ title, page, level }): Bookmark => ({ title, page: page! + 1, level, open: true, view: [] }));
    expect(splitByBookmarks(marks, 0, 9)).toEqual([{ first: 0, last: 0, title: '' }, { first: 1, last: 5, title: '一' }, { first: 6, last: 8, title: '二' }]);
    expect(splitByBookmarks(marks, 1, 9).map(({ first, title }) => [first, title])).toEqual([[0, ''], [1, '一'], [3, '1.2'], [6, '二'], [7, '2.1']]);
    expect(splitByBookmarks([], 0, 9)).toEqual([]);
  });
});

describe('writing the list back', () => {
  async function fixture() {
    const document = await PDFDocument.create();
    for (let page = 0; page < 3; page++) document.addPage([200, 300]);
    writeBookmarks(document, [
      { title: '原本', level: 0, open: false, page: 1, view: ['FitH', 123], color: [1, 0, 0] }, { title: '底下', level: 1, open: true, page: 2, view: ['Fit'] },
      { title: '別的檔案', level: 0, open: true, page: null, view: [] },
    ]);
    const { context, catalog } = document;
    // 指到別的檔案的書籤：這裡不能改，但要原樣留著。
    const last = catalog.lookup(PDFName.of('Outlines'), PDFDict).lookup(PDFName.of('Last'), PDFDict);
    last.set(PDFName.of('A'), context.obj({ S: 'GoToR', F: PDFHexString.fromText('other.pdf') }));
    return new File([new Uint8Array(await document.save())], 'a.pdf');
  }

  it('leaves untouched bookmarks as they were and points the others at the top of their page', async () => {
    const file = await fixture();
    const [first, second, other] = toRows(readBookmarks(await PDFDocument.load(await file.arrayBuffer())), newId);
    const [heading] = fromHeadings([{ title: '新標題', level: 0, page: 0, top: 58 }], newId);
    const { buffer } = await setBookmarks(file, [heading!, { ...first!, title: '改名' }, { ...second!, page: 0 }, other!], true);
    const document = await PDFDocument.load(buffer);
    expect(readBookmarks(document)).toEqual([
      { title: '新標題', level: 0, open: true, page: 0, view: ['XYZ', 0, 250, null] },
      { title: '改名', level: 0, open: false, page: 1, view: ['FitH', 123], color: [1, 0, 0] },
      { title: '底下', level: 1, open: true, page: 0, view: ['XYZ', 0, 300, null] },
      { title: '別的檔案', level: 0, open: true, page: null, view: ['XYZ', null, null, null] },
    ]);
    const kept = document.catalog.lookup(PDFName.of('Outlines'), PDFDict).lookup(PDFName.of('Last'), PDFDict).lookup(PDFName.of('A'), PDFDict);
    expect(kept.lookup(PDFName.of('S'))).toBe(PDFName.of('GoToR'));
    expect(showsBookmarks(document)).toBe(true);
  });

  it('removes every trace when the list is empty', async () => {
    const { buffer } = await setBookmarks(new File([(await setBookmarks(await fixture(), [row('x', 0)], true)).buffer], 'a.pdf'), [], true);
    const document = await PDFDocument.load(buffer);
    expect([readBookmarks(document), showsBookmarks(document)]).toEqual([[], false]);
    expect(document.context.enumerateIndirectObjects()).toHaveLength(6);
  });
});
