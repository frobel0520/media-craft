import { describe, expect, it } from 'vitest';
import type { Letter, PageContent, Shape } from './page-marks';
import { coverOf, findParts } from './pdf-figures';

const A4 = { width: 595, height: 842 };
const write = (text: string, x: number, y: number, size = 10, look?: Letter['look']): Letter[] => Array.from(text).map((letter, index) => ({ text: letter, x: x + index * size, y, width: size, size, angle: 0, starts: index === 0, ...(look && { look }) }));
const shape = (kind: Shape['kind'], left: number, top: number, right: number, bottom: number, color: string | null = '#1a73e8', more: Partial<Shape> = {}): Shape => ({ kind, left, top, right, bottom, color, ...more });
const page = (letters: Letter[][], shapes: Shape[], lines: Partial<PageContent> = {}): PageContent => ({ letters: letters.flat(), across: [], down: [], shapes, ...lines });
const figures = (content: PageContent) => findParts(content, A4, 0).figures.map(({ left, top, right, bottom, labels }) => [left, top, right, bottom, labels]);
const article = Array.from({ length: 6 }, (_, index) => write('一段寫得很長的文章內容每一行都有四十個字所以不會被當成圖表旁邊的標籤而是留在文章裡面', 80, 500 + index * 18));

describe('finding pictures', () => {
  it('takes the labels of a chart with it and leaves its caption in the text', () => {
    const bars = Array.from({ length: 5 }, (_, index) => shape('box', 150 + index * 40, 300 - index * 20, 175 + index * 40, 400)).concat(shape('line', 145, 400, 340, 400.5, '#999999'));
    const months = Array.from({ length: 5 }, (_, index) => write(`${index + 1}月`, 152 + index * 40, 412));
    const [[left, top, right, bottom, labels], ...more] = figures(page([...months, write('圖 1 每月訂單', 200, 436), ...article], bars)) as [[number, number, number, number, boolean]];
    expect(more).toEqual([]);
    expect([left, top, right, Math.round(bottom), labels]).toEqual([145, 220, 340, 414, true]);
  });

  it('does not take backgrounds, rules or the lines of a table for pictures', () => {
    const [xs, ys] = [[80, 200, 320], [100, 120, 140, 160]];
    const cells = ys.slice(0, 3).flatMap((y) => xs.slice(0, 2).map((x) => write('資料', x + 10, y + 14)));
    const grid = [...xs.map((x) => shape('line', x, 100, x + 0.5, 160)), ...ys.map((y) => shape('line', 80, y, 320, y + 0.5))];
    const content = page([...cells, ...article, write('一段有底色的提醒文字寫在這裡給大家看清楚', 90, 220)], [...grid, shape('box', 0, 0, 595, 842, '#f5f5f5'), shape('box', 80, 200, 400, 230, '#ffeecc'), shape('line', 80, 260, 500, 261)], { across: ys.map((at) => ({ at, from: 80, to: 320 })), down: xs.map((at) => ({ at, from: 100, to: 160 })) });
    expect(figures(content)).toEqual([]);
    expect(findParts(content, A4, 0).tables).toHaveLength(1);
  });

  it('joins two pictures side by side, and keeps text over a photo editable', () => {
    const image = (left: number, right: number) => shape('image', left, 100, right, 200, null, { pixels: 300 });
    expect(figures(page(article, [image(100, 200), image(215, 315)]))).toEqual([[100, 100, 315, 200, true]]);
    expect(figures(page([...article, write('照片上面寫著一段超過二十個字的標題文字讀者可以修改', 110, 180, 7)], [image(100, 400)]))).toEqual([[100, 100, 400, 200, false]]);
  });

  it('reads a sidebar apart from the page beside it', () => {
    const side = Array.from({ length: 4 }, (_, index) => write('側欄文字', 20, 100 + index * 30));
    const main = Array.from({ length: 4 }, (_, index) => write('右邊的文字內容', 250, 100 + index * 30));
    const { panels } = findParts(page([...side, ...main], [shape('box', 0, 0, 180, 842, '#113355')]), A4, 0);
    expect(panels.map(({ left, right }) => [left, right])).toEqual([[0, 180]]);
  });
});

describe('a page with one picture behind everything', () => {
  const whole = (kind: Shape['kind'], color: string | null = null) => shape(kind, 0, 0, 595, 842, color, { drawn: 3, pixels: 1190 });
  it('is a scan without text, or a background below the text', () => {
    expect(coverOf(page([], [whole('image')]), A4)).toMatchObject({ labels: true, density: 2 });
    expect(coverOf(page(article, [whole('path')]), A4)).toMatchObject({ labels: false, only: [3] });
  });

  it('is not needed for white paper or for a scan whose text was recognised', () => {
    expect(coverOf(page(article, [whole('box', '#ffffff')]), A4)).toBeNull();
    const hidden = { font: {}, color: '#000000', outlined: false, hidden: true };
    expect(coverOf(page([write('辨識出來看不到的文字總共有二十個字左右', 80, 100, 10, hidden)], [whole('image')]), A4)).toBeNull();
  });
});
