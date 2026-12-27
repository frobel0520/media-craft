import { inflateRawSync } from 'node:zlib';
import { expect, it } from 'vitest';
import type { TextRun } from './pdf-blocks';
import { PLAIN, type TextLook } from './pdf-looks';
import type { Slide, SlideParagraph, SlideText } from './pdf-slides';
import { boxOf, buildPptx, deckSize, PPTX_TYPE, type SlideArt } from './pptx';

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
const run = (text: string, look: Partial<TextLook> = {}): TextRun => ({ text, look: { ...PLAIN, size: 20, ...look } });
const paragraph = (runs: TextRun[], more: Partial<SlideParagraph> = {}): SlideParagraph => ({ runs, bullet: null, left: 0, hang: 0, step: 0, pitch: null, lines: 1, fit: 0, ...more });
const box = (paragraphs: SlideParagraph[], more: Partial<SlideText> = {}): SlideText => ({ turn: 0, vertical: false, left: 100, right: 300, base: 120, last: 120, align: 'left', wraps: false, paragraphs, ...more });
const slide = (texts: SlideText[], more: Partial<Slide> = {}): Slide => ({ page: 0, size: { width: 960, height: 540 }, texts, photos: [], except: [], flat: false, ...more });
const image = (byte: number, type = 'image/png') => new Blob([new Uint8Array([byte, 2, 3])], { type });
const WHITE: SlideArt = { background: { color: '#ffffff' }, photos: [] };
async function build(slides: Slide[], art: (index: number) => SlideArt = () => WHITE) {
  const blob = await buildPptx(slides, async (_, index) => art(index));
  expect(blob.type).toBe(PPTX_TYPE);
  return unzip(blob);
}

it('writes one slide per page and registers every part', async () => {
  const files = await build([slide([box([paragraph([run('第一頁')])])]), slide([])]);
  expect(Object.keys(files).filter((name) => /slides\/slide\d/.test(name))).toEqual(['ppt/slides/slide1.xml', 'ppt/slides/slide2.xml']);
  for (const name of Object.keys(files).filter((each) => each.endsWith('.xml') && !each.startsWith('['))) expect(files['[Content_Types].xml']).toContain(`PartName="/${name}"`);
  expect(files['ppt/presentation.xml']).toContain('<p:sldSz cx="12192000" cy="6858000"/>');
  expect(files['ppt/presentation.xml']!.match(/<p:sldId /g)).toHaveLength(2);
  // 白色的背景不必寫。
  expect(files['ppt/slides/slide2.xml']).not.toContain('<p:bg>');
});

it('keeps the look of each run and escapes what people type', async () => {
  const { 'ppt/slides/slide1.xml': xml, 'ppt/slides/_rels/slide1.xml.rels': links } = await build([slide([box([paragraph([
    run('A & <B>', { bold: true, italic: true, color: '#c00000' }), run('說明', { underline: true }), run('2', { raised: 'super' }), run('網站', { link: 'https://example.com/?a=1&b=2' }),
  ])])])]);
  expect(xml).toContain('sz="2000" b="1" i="1" dirty="0"><a:solidFill><a:srgbClr val="C00000"/></a:solidFill><a:latin typeface="Arial"/>');
  expect(xml).toContain('<a:t>A &amp; &lt;B&gt;</a:t>');
  expect(xml).toContain('lang="zh-TW" sz="2000" u="sng"');
  expect(xml).toContain('baseline="30000"');
  expect(xml).toContain('<a:hlinkClick r:id="rId2">');
  expect(links).toContain('Target="https://example.com/?a=1&amp;b=2" TargetMode="External"');
});

it('places the first line on its baseline whatever the line spacing is', () => {
  expect(boxOf(box([paragraph([run('一行')])]))).toEqual({ left: 100, right: 300, top: 100, bottom: 124, spacing: 1 });
  // 1.5 倍行高時，第一行也會往下移。
  const loose = box([paragraph([run('很多行')], { lines: 3, pitch: 36 })], { wraps: true, last: 192, align: 'justify' });
  expect(boxOf(loose)).toMatchObject({ left: 100, right: 300, top: 88, spacing: 1.5 });
  // 自動換行的方塊寬一點，字型差一點點也不會多一行。
  expect(boxOf({ ...loose, align: 'left' })).toMatchObject({ left: 100, right: 307 });
  expect(boxOf({ ...loose, align: 'center' })).toMatchObject({ left: 93, right: 307 });
});

it('writes bullets, indents and the space between paragraphs', async () => {
  const { 'ppt/slides/slide1.xml': xml } = await build([slide([box([
    paragraph([run('第一件事')], { bullet: { mark: '•', color: '#1a73e8', scale: 1 }, left: 20, hang: 20 }),
    paragraph([run('第二件事')], { bullet: { mark: '•', color: '#1a73e8', scale: 1 }, left: 20, hang: 20, step: 34 }),
    paragraph([run('首行縮排的一段')], { hang: -40, step: 24, fit: -0.2 }),
  ], { last: 178 })])]);
  expect(xml!.match(/marL="254000" indent="-254000"/g)).toHaveLength(2);
  expect(xml).toContain('<a:buClr><a:srgbClr val="1A73E8"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="•"/>');
  expect(xml).toContain('<a:spcBef><a:spcPts val="1000"/></a:spcBef>');
  expect(xml).toContain('marL="0" indent="508000"');
  expect(xml).toContain('spc="-20"');
});

it('turns boxes around their own centre and writes vertical text upright', async () => {
  const { 'ppt/slides/slide1.xml': xml } = await build([slide([
    box([paragraph([run('Side')])], { turn: 270, left: -400, right: -300, base: 60, last: 60 }), box([paragraph([run('直書')])], { turn: 90, vertical: true, left: 50, right: 90, base: -800, last: -800 }),
  ])]);
  // 轉 270 度：中心在 (52, 350)，寬 100、高 24。
  expect(xml).toContain('<a:xfrm rot="16200000"><a:off x="25400" y="4292600"/><a:ext cx="1270000" cy="304800"/></a:xfrm>');
  expect(xml).toContain('<a:xfrm><a:off x="10109200" y="635000"/><a:ext cx="304800" cy="508000"/></a:xfrm>');
  expect(xml).toContain('vert="eaVert"');
});

it('shares equal backgrounds and keeps photos on top of them', async () => {
  const photo = { left: 480, top: 100, right: 780, bottom: 300, only: [3], density: 2 };
  const files = await build([slide([], { photos: [photo] }), slide([]), slide([])], (index) => (
    index < 2 ? { background: { blob: image(1) }, photos: index ? [] : [image(9, 'image/jpeg')] } : { background: { color: '#12355b' }, photos: [] }
  ));
  expect(Object.keys(files).filter((name) => name.startsWith('ppt/media/'))).toEqual(['ppt/media/image1.png', 'ppt/media/image2.jpeg']);
  expect(files['ppt/slides/slide1.xml']).toContain('<p:bg><p:bgPr><a:blipFill');
  expect(files['ppt/slides/slide1.xml']).toContain('<a:off x="6096000" y="1270000"/><a:ext cx="3810000" cy="2540000"/>');
  expect(files['ppt/slides/_rels/slide2.xml.rels']).toContain('../media/image1.png');
  expect(files['ppt/slides/slide3.xml']).toContain('<p:bg><p:bgPr><a:solidFill><a:srgbClr val="12355B"/></a:solidFill>');
});

it('uses the most common page size and fits the other pages inside', async () => {
  const [wide, tall] = [slide([]), slide([box([paragraph([run('直的')])])], { size: { width: 540, height: 1080 } })];
  expect(deckSize([wide, tall, wide])).toEqual({ width: 960, height: 540 });
  const { 'ppt/slides/slide2.xml': xml } = await build([wide, tall, wide], () => ({ background: { blob: image(1) }, photos: [] }));
  // 縮成一半放中間，背景是一張圖片，字也一起縮小。
  expect(xml).not.toContain('<p:bg>');
  expect(xml).toContain('<a:off x="4381500" y="0"/><a:ext cx="3429000" cy="6858000"/>');
  expect(xml).toContain('sz="1000"');
  // PowerPoint 的投影片每邊是 1 到 56 吋。
  expect(deckSize([slide([], { size: { width: 40, height: 80 } })])).toEqual({ width: 72, height: 144 });
  expect(deckSize([slide([], { size: { width: 8064, height: 4032 } })])).toEqual({ width: 4032, height: 2016 });
});
