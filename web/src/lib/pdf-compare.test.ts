import { describe, expect, it } from 'vitest';
import { comparePages, type ComparePage, type Difference } from './pdf-compare';
import { readPage, type TextPiece } from './pdf-text';

const A4 = { width: 595, height: 842 };
function at(x: number, y: number, text: string, size = 12): TextPiece {
  const width = [...text].reduce((sum, letter) => sum + (letter.charCodeAt(0) > 0x2e7f ? size : size / 2), 0);
  return { text, x, y, width, size, angle: 0 };
}
const page = (pieces: TextPiece[]): ComparePage => ({ pieces, size: A4, text: readPage(pieces, A4) });
/** 照寬度換行的一段段文字，每頁 `perPage` 行。 */
function pages(paragraphs: string[], { perPage = 30, around }: { perPage?: number; around?: (page: number, count: number) => TextPiece[] } = {}): ComparePage[] {
  const rows = paragraphs.flatMap((text) => text.match(/.{1,36}/gu)!);
  const count = Math.ceil(rows.length / perPage);
  return Array.from({ length: count }, (_, index) => page([
    ...rows.slice(index * perPage, (index + 1) * perPage).map((text, row) => at(60, 130 + row * 20, text)), ...around?.(index, count) ?? [],
  ]));
}
/** 不會重複的一長段字。 */
const filler = (length: number, from: number) => `${String.fromCharCode(...Array.from({ length }, (_, index) => from + index))}。`;
const short = ({ kind, before, after }: Difference) => [kind, before, after];
const compare = (old: ComparePage[], fresh: ComparePage[]) => comparePages(old, fresh).differences;

const BODY = [filler(90, 0x4e00), '本契約總價為新臺幣 1,200,000 元整，甲方應於收到發票後 30 天內付款。', filler(120, 0x5000), '雙方同意以臺北地方法院為第一審管轄法院。', filler(80, 0x5200)];

describe('comparing the text of two files', () => {
  it('finds nothing in two copies, even when the lines and pages break elsewhere', () => {
    expect(compare(pages(BODY), pages(BODY))).toEqual([]);
    expect(compare(pages(BODY), pages(BODY, { perPage: 4 }))).toEqual([]);
  });

  it('lists every changed word with what is around it, and marks it on both pages', () => {
    const fresh = BODY.map((text) => text.replace('1,200,000', '1,350,000').replace('30 天', '45 天').replace('臺北', '新北'));
    const found = compare(pages(BODY), pages(fresh));
    expect(found.map(short)).toEqual([['changed', '1,200,000', '1,350,000'], ['changed', '30', '45'], ['changed', '臺', '新']]);
    expect(found[0]).toMatchObject({ lead: expect.stringMatching(/總價為新臺幣$/), tail: expect.stringMatching(/^元整/) });
    const [{ old: [mark] }] = found as [Difference];
    // 「本契約總價為新臺幣」9 個字之後空一格。
    expect(mark!.page).toBe(0);
    expect(mark!.box.x).toBeGreaterThan(60 + 9 * 12);
    expect(mark!.box.x + mark!.box.width).toBeLessThan(60 + 9 * 12 + 12 * 6 + 4);
  });

  it('points to where an added or removed sentence belongs in the other file', () => {
    const added = '甲方逾期付款者，應按日加計遲延利息。';
    const fresh = [BODY[0]!, BODY[1]!, added, ...BODY.slice(2)];
    const [difference, ...rest] = compare(pages(BODY), pages(fresh));
    expect(rest).toEqual([]);
    expect(short(difference!)).toEqual(['added', '', added]);
    expect(difference!.old).toEqual([expect.objectContaining({ caret: true })]);
    expect(difference!.new[0]).not.toHaveProperty('caret', true);
    expect(compare(pages(fresh), pages(BODY)).map(short)).toEqual([['removed', added, '']]);
  });

  it('tells a moved paragraph from one that was removed and another that was added', () => {
    const moved = compare(pages(BODY), pages([BODY[0]!, ...BODY.slice(2), BODY[1]!]));
    expect(moved).toHaveLength(1);
    expect(moved[0]).toMatchObject({ kind: 'moved', before: moved[0]!.after });
    expect(moved[0]!.old).not.toEqual([]);
    expect(moved[0]!.new).not.toEqual([]);
  });

  it('reports a changed header once, and never the page numbers', () => {
    const around = (version: string) => (index: number, count: number) => [at(60, 40, `契約書 版本 ${version}`), at(280, 810, `第 ${index + 1} 頁，共 ${count} 頁`)];
    const longer = [...BODY, filler(300, 0x6000), filler(300, 0x6800)];
    const old = pages(longer, { perPage: 8, around: around('1.0') });
    expect(compare(old, pages(longer, { perPage: 6, around: around('1.0') }))).toEqual([]);
    const [difference, ...rest] = compare(old, pages(longer, { perPage: 8, around: around('1.1') }));
    expect(rest).toEqual([]);
    expect(difference).toMatchObject({ kind: 'changed', before: '1.0', after: '1.1', repeats: old.length });
  });

  it('pairs the pages by what is on them when a page was put in between', () => {
    const texts = [0x4e00, 0x5000, 0x5200, 0x5400].map((from) => filler(200, from));
    const old = [texts[0]!, texts[1]!, texts[2]!].flatMap((text) => pages([text]));
    const fresh = [texts[0]!, texts[3]!, texts[1]!, texts[2]!].flatMap((text) => pages([text]));
    expect(comparePages(old, fresh).pairs).toEqual([{ old: 0, new: 0 }, { old: null, new: 1 }, { old: 1, new: 2 }, { old: 2, new: 3 }]);
  });
});
