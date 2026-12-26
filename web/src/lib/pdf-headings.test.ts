import { describe, expect, it } from 'vitest';
import type { Paragraph, PdfDocument } from './pdf-blocks';
import { depthOf, findHeadings } from './pdf-headings';
import type { TextLook } from './pdf-looks';

const look = (size: number, bold = false) => ({ size, bold, font: 'sans', color: '#000000' }) as TextLook;
const line = (text: string, size = 12, more: Partial<Paragraph> & { bold?: boolean; page?: number; top?: number } = {}): Paragraph => {
  const { bold = false, page = 0, top = 0, ...rest } = more;
  return { kind: 'text', runs: [{ text, look: look(size, bold) }], at: { page, top }, level: size > 13.5 ? 1 : 0, bullet: null, align: 'left', first: 0, pitch: 18, shade: null, behind: [], rules: {}, stops: [], before: 0, newPage: false, indent: 0, ...rest };
};
const read = (blocks: Paragraph[]) => findHeadings({ sections: [{ size: { width: 595, height: 842 }, margin: { left: 0, right: 0, top: 0, bottom: 0 }, blocks }], body: look(12) } as unknown as PdfDocument)
  .map(({ title, level, page }) => `${'-'.repeat(level)}${title}@${page}`);

describe('headings of a PDF', () => {
  it('ranks by size, weight and numbering, and keeps the cover title apart', () => {
    expect(read([
      line('服務品質之研究', 26), line('第一章 緒論', 20, { page: 1 }), line('本研究以問卷調查的方式蒐集資料。'), line('1.1 背景', 15, { page: 1, top: 90 }), line('1.1.1 補充', 12, { bold: true, page: 2 }),
      line('重點：', 12, { bold: true }), line('第二章 文獻', 20, { page: 3 }), line('2.1 相關研究', 14.2, { page: 3, top: 80 }),
    ])).toEqual(['服務品質之研究@0', '第一章 緒論@1', '-1.1 背景@1', '--1.1.1 補充@2', '第二章 文獻@3', '-2.1 相關研究@3']);
  });

  it('joins a title that wraps, but not two numbered ones', () => {
    expect(read([line('Trace-based Type Specialization for', 18, { top: 50 }), line('Dynamic Languages', 18, { top: 72 }), line('1. Intro', 14, { top: 200 }), line('2. Method', 14, { top: 220 })]))
      .toEqual(['Trace-based Type Specialization for Dynamic Languages@0', '1. Intro@0', '2. Method@0']);
  });

  it('skips contents entries, bullets, addresses and numbers', () => {
    expect(read([
      line('第一章 緒論 .......... 3'), line('第三章 結果'), line('service@example.com', 18), line('2024', 18), line('項目', 18, { bullet: '•' }), line('第二章說明了研究方法，並且討論後續的方向。'),
    ])).toEqual(['第三章 結果@0']);
    expect(read([line('只有內文')])).toEqual([]);
  });

  it('knows how deep a number goes', () => {
    expect(['第三章 方法', '第 2 節 對象', '1.2 目的', '3.1.4 限制', 'A.1 Data', 'Chapter 4', '一、目標', '摘要'].map((title) => depthOf(title)))
      .toEqual([[1, true], [2, true], [2, true], [3, true], [2, true], [1, true], [1, true], [1, false]].map(([depth, numbered]) => ({ depth, numbered })));
  });
});
