import { describe, expect, it } from 'vitest';
import type { Letter, LetterLook, PageContent, Shape } from './page-marks';
import { textOf, type PageLink, type SourcePage } from './pdf-blocks';
import { findParts } from './pdf-figures';
import { readSlides, type SlideText } from './pdf-slides';
import { WIDE } from './pdf-text';

const WIDESCREEN = { width: 960, height: 540 };
const look = (name = 'Arial', color = '#000000'): LetterLook => ({ font: { name }, color, outlined: false });
const PLAIN = look();
/** 從 `x` 開始寫一段字；中文寬度一個字級，其他一半。 */
function write(text: string, x: number, y: number, size = 20, style = PLAIN, angle = 0): Letter[] {
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  let at = 0;
  return Array.from(text).map((letter, index) => {
    const width = WIDE.test(letter) || letter === '\u3000' ? size : size / 2;
    at += width;
    return { text: letter, x: x + (at - width) * cos, y: y + (at - width) * sin, width, size, angle, starts: index === 0, look: style };
  });
}
let next = 0;
const shape = (kind: Shape['kind'], left: number, top: number, right: number, bottom: number, color: string | null = '#1a73e8'): Shape => ({ kind, left, top, right, bottom, color, drawn: next++, ...(kind === 'image' && { color: null, pixels: 800 }) });
function source(letters: Letter[][], more: Partial<PageContent> & { links?: PageLink[]; size?: typeof WIDESCREEN } = {}): SourcePage {
  const { links = [], size = WIDESCREEN, ...lines } = more;
  const content: PageContent = { letters: letters.flat(), across: [], down: [], shapes: [], ...lines };
  return { content, size, links, parts: findParts(content, size, 0) };
}
const read = (page: SourcePage, photos = true) => readSlides([page], { photos })[0]!;
const texts = (boxes: readonly SlideText[]) => boxes.map(({ paragraphs }) => paragraphs.map(({ runs }) => textOf(runs)));
const FULL = '這是一段測試用的文章內容每一行都剛好寫滿二十個字然後才換到下一行繼續寫下去';
const row = (from: number) => Array.from(FULL).slice(from, from + 20).join('');

describe('text boxes', () => {
  it('joins the lines of one paragraph and keeps separate blocks apart', () => {
    const slide = read(source([
      write('三個重點', 60, 60, 32), write(row(0), 60, 140), write(row(5), 60, 166), write('最後一行', 60, 192), write('另一段', 60, 240), write('右邊的說明', 600, 140),
    ]));
    expect(texts(slide.texts)).toEqual([['三個重點'], [`${row(0)}${row(5)}最後一行`], ['另一段'], ['右邊的說明']].sort((a, b) => slide.texts.findIndex((box) => textOf(box.paragraphs[0]!.runs) === a[0]) - slide.texts.findIndex((box) => textOf(box.paragraphs[0]!.runs) === b[0])));
    const article = slide.texts.find(({ wraps }) => wraps)!;
    expect(article).toMatchObject({ left: 60, right: 460, base: 140, last: 192, align: 'justify' });
    expect(article.paragraphs[0]).toMatchObject({ lines: 3, pitch: 26, step: 0 });
  });

  it('joins words that were hyphenated at the end of a line', () => {
    const line = 'A long sentence that keeps going until it reaches the inter-';
    const [box] = read(source([write(line, 60, 100, 16), write('national edge of the box and stops', 60, 120, 16)])).texts;
    expect(texts([box!])).toEqual([[`${line.slice(0, -1)}national edge of the box and stops`]]);
  });

  it('keeps the indent of the first line', () => {
    const [box] = read(source([write(row(0).slice(2), 100, 100), write(row(3), 60, 126), write('結尾', 60, 152), write(row(1).slice(2), 100, 178), write(row(4), 60, 204)])).texts;
    expect(box!.paragraphs.map(({ left, hang, lines }) => [left, hang, lines])).toEqual([[0, -40, 3], [0, -40, 2]]);
  });

  it('turns bullets and numbers into lists, also when the dots are drawn', () => {
    const dot = shape('path', 60, 231, 65, 236, '#c00000');
    const slide = read(source([
      write('•', 60, 100), write('第一件事', 80, 100), write('•', 60, 130), write('第二件事', 80, 130),
      write('1. 選擇檔案', 400, 100), write('2. 看過預覽', 400, 130),
      write('畫出來的圓點', 80, 240),
    ], { shapes: [dot] }));
    const [bullets, numbers, drawn] = ['第一件事', '1.\t選擇檔案', '畫出來的圓點'].map((text) => slide.texts.find((box) => textOf(box.paragraphs[0]!.runs) === text)!);
    expect(bullets!.paragraphs.map(({ bullet, left, hang }) => [bullet?.mark, left, hang])).toEqual([['•', 20, 20], ['•', 20, 20]]);
    expect(numbers!.paragraphs.map(({ bullet, hang, runs }) => [bullet, hang, textOf(runs)])).toEqual([[null, 30, '1.\t選擇檔案'], [null, 30, '2.\t看過預覽']]);
    expect(drawn!.paragraphs[0]!.bullet).toMatchObject({ mark: '•' });
    // 圓點變成項目符號，背景裡就不要再畫一次。
    expect(slide.except).toContain(dot.drawn);
  });

  it('centres what sits in the middle of the page or of a card', () => {
    const card = shape('box', 100, 100, 300, 300, '#e8f0fe');
    const slide = read(source([write('正中間的標題', 420, 60), write('174', 185, 200), write('功能', 180, 260), write('靠左', 60, 500)], { shapes: [card] }));
    expect(slide.texts.map((box) => [textOf(box.paragraphs[0]!.runs), box.align])).toEqual(expect.arrayContaining([['正中間的標題', 'center'], ['174', 'center'], ['功能', 'center'], ['靠左', 'left']]));
  });

  it('never joins lines of a table of contents, a card title or text on different cards', () => {
    const dots = '. '.repeat(20);
    const slide = read(source([
      write(`第一章${dots}1`, 60, 100), write(`第二章${dots}3`, 60, 126),
      write('左卡片', 600, 200), write('右卡片', 680, 200),
    ], { shapes: [shape('box', 590, 150, 670, 250, '#fde293'), shape('box', 670, 150, 760, 250, '#a8dab5')] }));
    expect(slide.texts.every(({ wraps }) => !wraps)).toBe(true);
    expect(texts(slide.texts)).toEqual(expect.arrayContaining([['左卡片'], ['右卡片']]));
  });

  it('keeps every table cell in its own box', () => {
    const across = [100, 130, 160].map((at) => ({ at, from: 60, to: 460 }));
    const down = [60, 260, 460].map((at) => ({ at, from: 100, to: 160 }));
    const slide = read(source([write('品名', 70, 120, 12), write('數量', 270, 120, 12), write('原子筆', 70, 150, 12), write('12', 270, 150, 12)], { across, down }));
    expect(texts(slide.texts)).toEqual([['品名'], ['數量'], ['原子筆'], ['12']]);
  });

  it('turns sideways and slanted text and leaves out hidden letters', () => {
    const slide = read(source([write('Label', 40, 400, 20, PLAIN, 270), write('機密', 300, 300, 40, PLAIN, 315), write('看不到', 60, 60, 20, { ...PLAIN, hidden: true })]));
    expect(slide.texts.map((box) => [textOf(box.paragraphs[0]!.runs), Math.round(box.turn)])).toEqual([['Label', 270], ['機密', 315]]);
  });

  it('squeezes text when the stand-in font is wider than the original', () => {
    const narrow = write('WWWWWWWWWWWWWWW', 60, 100, 20, look('SomeSans')).map((letter, index) => ({ ...letter, x: 60 + index * 18.5, width: 18.5 }));
    const [box] = read(source([narrow])).texts;
    expect(box!.paragraphs[0]!.fit).toBeCloseTo(18.5 - 18.88, 1);
    expect(read(source([write('一般的字', 60, 100)])).texts[0]!.paragraphs[0]!.fit).toBe(0);
  });

  it('uses real underlines only for lines right under the text', () => {
    const [under, far] = [shape('line', 60, 102, 140, 103, '#000000'), shape('line', 60, 400, 900, 401, '#000000')];
    const slide = read(source([write('重點說明', 60, 100)], { shapes: [under, far], across: [{ at: 102.5, from: 60, to: 140 }, { at: 400.5, from: 60, to: 900 }] }));
    expect(slide.texts[0]!.paragraphs[0]!.runs[0]!.look.underline).toBe(true);
    expect(slide.except).toEqual([under.drawn]);
  });
});

describe('photos', () => {
  const photo = shape('image', 500, 100, 800, 300);
  it('separates photos that nothing is drawn over', () => {
    const slide = read(source([write('說明', 60, 100)], { shapes: [photo] }));
    expect(slide.photos).toEqual([expect.objectContaining({ left: 500, top: 100, right: 800, bottom: 300, only: [photo.drawn] })]);
    expect(slide.except).toEqual([photo.drawn]);
    expect(read(source([write('說明', 60, 100)], { shapes: [photo] }), false).photos).toEqual([]);
  });

  it('keeps covered photos, full-page pictures and icons in the background', () => {
    const cover = shape('box', 520, 200, 780, 280, '#ffffff');
    expect(read(source([], { shapes: [photo, cover] })).photos).toEqual([]);
    expect(read(source([], { shapes: [shape('image', 0, 0, 960, 540)] })).photos).toEqual([]);
    expect(read(source([], { shapes: [shape('image', 10, 10, 18, 18)] })).photos).toEqual([]);
  });

  it('puts the strips of one picture back together', () => {
    const strips = [0, 1, 2].map((index) => shape('image', 500, 100 + index * 50, 800, 150 + index * 50));
    expect(read(source([], { shapes: strips })).photos).toEqual([expect.objectContaining({ top: 100, bottom: 250, only: strips.map(({ drawn }) => drawn) })]);
  });
});

it('draws a page as one picture when its letters cannot be read', () => {
  const page = source([write('!@#$%^&*()_+{}|:<>?~!@#$%^&*()_+', 60, 100, 12)], { shapes: [shape('image', 500, 100, 800, 300)] });
  expect(read(page)).toMatchObject({ flat: true, texts: [], photos: [], except: [] });
});
