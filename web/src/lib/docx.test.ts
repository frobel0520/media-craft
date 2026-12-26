import { inflateRawSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { buildDocx, DOCX_TYPE, picturesOf } from './docx';
import type { Block, Paragraph, PdfDocument, Section, TextRun } from './pdf-blocks';
import { PLAIN, type TextLook } from './pdf-looks';

async function unzip(blob: Blob): Promise<Record<string, string>> {
  const bytes = new Uint8Array(await new Response(blob).arrayBuffer());
  const view = new DataView(bytes.buffer);
  const files: Record<string, string> = {};
  let at = view.getUint32(bytes.length - 6, true);
  for (let index = 0; index < view.getUint16(bytes.length - 12, true); index++) {
    const [packed, nameLength, offset] = [view.getUint32(at + 20, true), view.getUint16(at + 28, true), view.getUint32(at + 42, true)];
    const start = offset + 30 + nameLength;
    files[new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength))] = new TextDecoder().decode(view.getUint16(at + 10, true) ? inflateRawSync(bytes.subarray(start, start + packed)) : bytes.subarray(start, start + packed));
    at += 46 + nameLength;
  }
  return files;
}
/** 標籤有沒有成對，文字裡有沒有漏掉的符號。 */
function isWellFormed(xml: string): boolean {
  const open: string[] = [];
  const rest = xml.replace(/^<\?xml.*?\?>/, '').replace(/<(\/?)([\w:]+)((?: [\w:]+="[^"<]*")*)(\/?)>/g, (_, end: string, name: string, _more: string, alone: string) => {
    if (end) return open.pop() === name ? '' : '<';
    if (!alone) open.push(name);
    return '';
  });
  return !open.length && !/[<>]|&(?!\w+;|#)/.test(rest);
}
const run = (text: string, look: Partial<TextLook> = {}): TextRun => ({ text, look: { ...PLAIN, ...look } });
const text = (runs: TextRun[], more: Partial<Paragraph> = {}): Paragraph => ({ kind: 'text', runs, level: 0, bullet: null, align: 'left', first: 0, pitch: 18, shade: null, behind: [], rules: {}, stops: [], before: 0, newPage: false, indent: 0, ...more });
const placed = { before: 0, newPage: false, indent: 0 };
const section = (blocks: Block[], size = { width: 595, height: 842 }): Section => ({ size, margin: { left: 72, right: 72, top: 72, bottom: 72 }, blocks });
const paper = (blocks: Block[], more: Partial<PdfDocument> = {}): PdfDocument => ({ sections: [section(blocks)], header: [], footer: [], floats: [], bareFirst: false, firstNumber: 1, body: PLAIN, asPicture: [], oversized: [], ...more });
const figure = { left: 0, top: 0, right: 100, bottom: 50, labels: true, density: 2 };
const png = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
async function build(document: PdfDocument) {
  const blob = await buildDocx(document, picturesOf(document).map((picture) => ({ ...picture, blob: png })));
  expect(blob.type).toBe(DOCX_TYPE);
  const files = await unzip(blob);
  // 每一個部分都是正確的 XML，用到的關聯都登記過。
  for (const [name, content] of Object.entries(files)) {
    if (name.startsWith('word/media/')) continue;
    expect([name, isWellFormed(content)]).toEqual([name, true]);
    const known = [...(files[name.replace(/^word\//, 'word/_rels/') + '.rels'] ?? '').matchAll(/ Id="(\w+)"/g)].map(([, id]) => id);
    for (const [, id] of content.matchAll(/ r:(?:id|embed)="(\w+)"/g)) expect(known).toContain(id);
  }
  return files;
}

it('writes the looks that differ from the rest of the document', async () => {
  const files = await build(paper([
    text([run('標題 <A&B>', { size: 18, bold: true })], { level: 1, newPage: true }),
    text([run('一般、'), run('粗體', { bold: true }), run('紅字', { color: '#c00000' }), run('網站', { link: 'https://example.com/?a=1&b=2', underline: true }), run('2', { raised: 'super' }), run('標楷', { font: 'kai' })], { align: 'both', first: 22, before: 6 }),
  ]));
  const body = files['word/document.xml']!;
  expect(body).toContain('<w:pStyle w:val="Heading1"/><w:keepNext/><w:pageBreakBefore/>');
  expect(body).toContain('<w:t xml:space="preserve">標題 &lt;A&amp;B&gt;</w:t>');
  expect(body).toMatch(/<w:r><w:t[^>]*>一般、<\/w:t><\/w:r><w:r><w:rPr><w:b\/><w:bCs\/><\/w:rPr><w:t[^>]*>粗體/);
  expect(body).toContain('<w:color w:val="C00000"/>');
  expect(body).toContain('<w:vertAlign w:val="superscript"/>');
  expect(body).toContain('w:eastAsia="標楷體"');
  expect(body).toContain('<w:spacing w:before="120" w:after="0" w:line="360" w:lineRule="atLeast"/><w:ind w:left="0" w:firstLine="440"/><w:jc w:val="both"/>');
  expect(files['word/_rels/document.xml.rels']).toContain('Target="https://example.com/?a=1&amp;b=2" TargetMode="External"');
  expect(files['word/styles.xml']).toMatch(/w:styleId="Heading1".*?<w:sz w:val="36"\/>/);
});

it('makes real lists, tabs, coloured boxes and rules', async () => {
  const files = await build(paper([
    text([run('第一項')], { bullet: '•', indent: 18, first: -18 }), text([run('第二項')], { bullet: '•', indent: 18, first: -18 }), text([run('另一種')], { bullet: '▪', indent: 18, first: -18 }),
    text([run('第一章\t12')], { stops: [{ at: 400, right: true, dots: true }] }),
    text([run('注意')], { shade: { color: '#fff3cd', left: 8, right: 8, top: 6, inset: 0, accent: { space: 0, color: '#ffaa00', width: 3 } } }),
    text([run('小標')], { rules: { bottom: { space: 2, color: '#336699', width: 1 } } }),
  ]));
  const body = files['word/document.xml']!;
  expect([...body.matchAll(/<w:numId w:val="(\d)"\/>/g)].map(([, id]) => id)).toEqual(['1', '1', '2']);
  expect([...files['word/numbering.xml']!.matchAll(/<w:lvlText w:val="(.)"\/>/g)].map(([, mark]) => mark)).toEqual(['•', '▪']);
  expect(body).toContain('<w:tab w:val="right" w:leader="dot" w:pos="8000"/>');
  expect(body).toContain('第一章</w:t><w:tab/>');
  expect(body).toContain('<w:left w:val="single" w:sz="24" w:space="8" w:color="FFAA00"/>');
  expect(body).toContain('<w:shd w:val="clear" w:color="auto" w:fill="FFF3CD"/>');
  expect(body).toContain('<w:pBdr><w:bottom w:val="single" w:sz="8" w:space="2" w:color="336699"/></w:pBdr>');
});

it('writes tables with merged cells and always has a paragraph after them', async () => {
  const cell = (value: string, shade: string | null = null) => ({ runs: value ? [run(value)] : [], align: 'center' as const, shade });
  const files = await build(paper([{
    ...placed, kind: 'table', borders: 'all', line: '#333333', widths: [100, 50, 50], heights: [20, 40], merges: [{ row: 0, column: 0, rows: 2, columns: 1 }, { row: 0, column: 1, rows: 1, columns: 2 }],
    cells: [[cell('合併', '#eeeeee'), cell('兩欄'), cell('')], [cell(''), cell('一'), cell('二')]],
  }]));
  const body = files['word/document.xml']!;
  expect(body.match(/<w:tc>/g)).toHaveLength(5);
  expect(body).toContain('<w:vMerge w:val="restart"/><w:shd w:val="clear" w:color="auto" w:fill="EEEEEE"/>');
  expect(body).toContain('<w:tcW w:w="2000" w:type="dxa"/><w:gridSpan w:val="2"/>');
  expect(body).toContain('<w:trHeight w:val="800" w:hRule="atLeast"/>');
  expect(body).toContain('w:color="333333"');
  expect(body).toMatch(/<\/w:tbl><w:p>.*<\/w:p><w:sectPr>/);
});

it('puts pictures in the text, behind it and over the whole page', async () => {
  const large = { width: 3168, height: 1584 };
  const document = paper([
    { ...placed, kind: 'picture', page: 0, figure, align: 'center' }, text([run('照片上的字')], { behind: [{ page: 0, figure: { ...figure }, x: -10, y: -40 }] }),
    { ...placed, kind: 'columns', height: 0, cells: [{ width: 60, pad: 0, below: 0, shade: null, blocks: [{ ...placed, kind: 'picture', page: 0, figure: { ...figure }, align: 'left' }] }, { width: 391, pad: 5, below: 0, shade: '#113355', blocks: [text([run('說明')])] }] },
  ]);
  document.sections.push(section([{ ...placed, kind: 'cover', page: 1, figure: { ...figure, right: large.width, bottom: large.height } }], large));
  const files = await build(document);
  const body = files['word/document.xml']!;
  expect(Object.keys(files).filter((name) => name.startsWith('word/media/'))).toEqual(['word/media/image1.png', 'word/media/image2.png', 'word/media/image3.png', 'word/media/image4.png']);
  // 一點是 12700 個單位；格子只有 60 點寬，圖跟著縮小。
  expect([...body.matchAll(/<wp:extent cx="(\d+)"/g)].map(([, wide]) => Number(wide) / 12700)).toEqual([100, 100, 60, 1584]);
  expect(body).toContain('behindDoc="1"');
  expect(body).toContain('<w:pgSz w:w="31680" w:h="15840" w:orient="landscape"/>');
  expect(body.match(/<w:sectPr>/g)).toHaveLength(2);
});

it('repeats the header and footer and lets Word count the pages', async () => {
  const files = await build(paper([text([run('內文')])], {
    header: [text([run('公司')], { align: 'right' })], footer: [text([run('第 '), { ...run('3'), field: 'page' }, run(' 頁，共 '), { ...run('9'), field: 'pages' }, run(' 頁')])], floats: [{ page: 0, figure }], firstNumber: 3, bareFirst: true,
  }));
  expect(files['word/footer.xml']).toMatch(/> PAGE <.*> NUMPAGES </);
  expect(files['word/header.xml']).toContain('r:embed="rImage1"');
  expect(files['word/document.xml']).toContain('<w:pgNumType w:start="3"/><w:titlePg/>');
});

it('makes a file that opens even when the pages are empty', async () => {
  expect((await build(paper([])))['word/document.xml']).toContain('<w:body><w:p/><w:sectPr>');
});
