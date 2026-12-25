import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFStream, PDFString, StandardFonts, decodePDFRawStream, type PDFPage } from 'pdf-lib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { BASELINE, PROGRESSIVE } from './jpeg-gray.fixtures';
import { readFunction } from './pdf-function';
import { grayPdf } from './pdf-gray';
import { grayContent, type PatternSpace } from './pdf-gray-content';
import { CMYK, GRAY, grayOfCmyk, readSpace, RGB, type ColorSpace } from './pdf-gray-space';

const name = (value: string) => PDFName.of(value);
const bytes = (text: string) => Uint8Array.from(text, (letter) => letter.charCodeAt(0));
const text = (value: Uint8Array) => new TextDecoder('latin1').decode(value);
type Literal = Parameters<PDFDocument['context']['obj']>[0];

describe('grayContent', () => {
  const spaces: Record<string, ColorSpace | PatternSpace> = { DeviceRGB: RGB, DeviceCMYK: CMYK, DeviceGray: GRAY, Ink: { ...GRAY, kind: 'other', initial: [1], toGray: ([value = 0]) => 1 - value }, Any: { pattern: true, under: RGB } };
  const run = (content: string, begins: 'gray' | 'inherited' = 'gray') => {
    const result = grayContent(bytes(content), begins, (key) => spaces[key] ?? null);
    return { ...result, text: text(result.bytes) };
  };

  it('changes every way of choosing a colour and nothing else', () => {
    expect(run('q 1 0 0 rg 0 0 5 5 re f 0 1 0 RG S Q').text).toBe('q 0.299 g 0 0 5 5 re f 0.587 G S Q');
    expect(run('0 0 0 1 k .5 0 0 rg').text).toBe('0 g 0.1495 g');
    expect(run('/DeviceRGB cs 0 0 1 sc /DeviceCMYK CS 0 0 0 .4 SCN').text).toBe('0 g 0.114 g 0 G 0.6 G');
    expect(run('/Ink cs .25 scn').text).toBe('0 g 0.75 g');
    expect(run('0.5 g 1 w 2 J [3 1] 0 d /F1 12 Tf').changed).toBe(false);
  });

  it('does not touch text, comments or names that look like commands', () => {
    const content = '% 1 0 0 rg\nBT (1 0 0 rg \\) \\\\) Tj <31203020302072672> Tj [(a) -20 (0 0 1 rg)] TJ /rg gs /P <</MCID 0>> BDC EMC ET';
    expect(run(content).text).toBe(content);
  });

  it('remembers the colour space across q and Q', () => {
    expect(run('/DeviceRGB cs q /Ink cs 1 sc Q 1 1 1 sc').text).toBe('0 g q 0 g 0 g Q 1 g');
  });

  it('gives uncoloured patterns one number and leaves coloured ones', () => {
    expect(run('/Any cs 1 0 0 /P1 scn /Pattern cs /P2 scn').text).toBe('/Any cs 0.299 /P1 scn /Pattern cs /P2 scn');
    expect([...run('/Pattern cs /P2 scn').used.Pattern]).toEqual(['P2']);
  });

  it('says when something is left coloured', () => {
    expect(run('/Mystery cs 1 2 3 sc').complete).toBe(false);
    expect(run('/Mystery cs 1 2 3 sc').text).toBe('/Mystery cs 1 2 3 sc');
    expect(run('BI /W 1 /H 1 /BPC 8 /CS /RGB ID abc EI').complete).toBe(false);
  });

  it('tells real colours from black, white and gray', () => {
    expect(run('0 0 0 rg 1 1 1 RG 0 0 0 1 k .5 .5 .5 rg').colored).toBe(false);
    expect(run('0 0 .1 rg').colored).toBe(true);
    expect(run('.1 0 0 0 k').colored).toBe(true);
  });

  it('counts unbalanced q and Q, and skips over picture data', () => {
    expect(run('Q q q Q q')).toMatchObject({ missing: 1, open: 2 });
    const { used } = grayContent(bytes('BI /W 4 /H 1 /BPC 8 /CS /G ID 1 0 0 rg EI\xff\xfe EI /X Do'), 'gray', () => null, () => '');
    expect([...used.XObject]).toEqual(['X']);
  });
});

describe('colour spaces and functions', () => {
  const context = async () => (await PDFDocument.create()).context;

  it('keeps black ink as it is and makes cyan darker than yellow', () => {
    expect(grayOfCmyk(0, 0, 0, 0.3)).toBeCloseTo(0.7);
    expect(grayOfCmyk(0, 0, 0, 0)).toBe(1);
    expect(grayOfCmyk(1, 1, 1, 1)).toBe(0);
    expect(grayOfCmyk(1, 0, 0, 0)).toBeLessThan(grayOfCmyk(0, 0, 1, 0));
  });

  it('reads indexed, spot and Lab colours', async () => {
    const pdf = await context();
    const indexed = readSpace(pdf.obj(['Indexed', 'DeviceRGB', 1, PDFString.of('\xff\x00\x00\x00\xff\x00')] as Literal), pdf)!;
    expect([...indexed.palette!]).toEqual([76, 150]);
    const spot = readSpace(pdf.obj(['Separation', 'Gold', 'DeviceRGB', { FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [1, 0, 0], N: 1 }] as Literal), pdf)!;
    expect(spot.toGray([0])).toBeCloseTo(1);
    expect(spot.toGray([1])).toBeCloseTo(0.299);
    const lab = readSpace(pdf.obj(['Lab', { WhitePoint: [0.95, 1, 1.09] }] as Literal), pdf)!;
    expect(lab.toGray([0, 0, 0])).toBe(0);
    expect(lab.toGray([100, 40, -40])).toBeCloseTo(1);
    expect(lab.toGray([53.6, 0, 0])).toBeCloseTo(0.5, 1);
    expect(readSpace(name('Pattern'), pdf)).toBeNull();
  });

  it('runs every kind of function', async () => {
    const pdf = await context();
    const power = { FunctionType: 2, Domain: [0, 1], C0: [0], C1: [1], N: 2 };
    expect(readFunction(pdf.obj(power), pdf)!([0.5])).toEqual([0.25]);
    expect(readFunction(pdf.obj([power, power]), pdf)!([0.5])).toEqual([0.25, 0.25]);
    const joined = readFunction(pdf.obj({ FunctionType: 3, Domain: [0, 1], Functions: [power, power], Bounds: [0.5], Encode: [0, 1, 1, 0] }), pdf)!;
    expect([joined([0.25])[0], joined([0.5])[0], joined([1])[0]]).toEqual([0.25, 1, 0]);
    const sampled = readFunction(pdf.flateStream(Uint8Array.of(0, 255, 100, 0), { FunctionType: 0, Domain: [0, 1], Range: [0, 1, 0, 1], Size: [2], BitsPerSample: 8 }), pdf);
    expect(sampled!([0.5])[0]).toBeCloseTo(50 / 255);
    expect(sampled!([0.5])[1]).toBeCloseTo(0.5);
    const program = (code: string, outputs = 1) => readFunction(PDFRawStream.of(pdf.obj({ FunctionType: 4, Domain: [0, 1, 0, 1], Range: Array.from({ length: outputs * 2 }, (_, index) => index % 2) }) as PDFDict, bytes(code)), pdf);
    expect(program('{ 1 index 0.5 mul 3 1 roll add 2 div }', 2)!([0.4, 0.6])).toEqual([0.2, 0.5]);
    expect(program('{ gt { 1 } { 0.25 } ifelse }')!([0.4, 0.6])).toEqual([0.25]);
    expect(program('{ pop dup 0.5 lt { pop 0 } if }')!([0.4, 1])).toEqual([0]);
    expect(program('{ surprise }')).toBeNull();
    expect(program('{ 1 ')).toBeNull();
  });
});

async function convert(edit: (document: PDFDocument, page: PDFPage) => void | Promise<void>) {
  const source = await PDFDocument.create({ updateMetadata: false });
  const page = source.addPage([200, 200]);
  await edit(source, page);
  const before = new Uint8Array(await source.save({ useObjectStreams: false }));
  const steps: Array<[number, number]> = [];
  const { buffer, pageCount, gray } = await grayPdf(new File([before], 'a.pdf'), (done, total) => steps.push([done, total]));
  const after = await PDFDocument.load(buffer.slice(0), { updateMetadata: false });
  const contents = after.getPages().map(({ node }) => text(decodePDFRawStream(node.lookup(name('Contents')) as PDFRawStream).decode()));
  return { before, buffer, pageCount, gray, steps, after, contents };
}
/** 用 PDF.js 解出頁面上第一張圖片的像素，每點一個亮度。 */
async function picture(data: Uint8Array): Promise<number[]> {
  const task = getDocument({ data: data.slice(), isOffscreenCanvasSupported: false, verbosity: 0 });
  const page = await (await task.promise).getPage(1);
  const { fnArray, argsArray } = await page.getOperatorList();
  const [key] = argsArray[fnArray.indexOf(OPS.paintImageXObject)] as [string];
  const { data: pixels, width, height } = page.objs.get(key) as { data: Uint8Array; width: number; height: number };
  const unit = pixels.length / (width * height);
  const light = Array.from({ length: width * height }, (_, index) => (
    unit < 3 ? pixels[index]! : 0.299 * pixels[index * unit]! + 0.587 * pixels[index * unit + 1]! + 0.114 * pixels[index * unit + 2]!
  ));
  await task.destroy();
  return light;
}
const imageOn = (page: PDFPage, document: PDFDocument, dict: Record<string, unknown>, data: Uint8Array) => {
  const ref = document.context.register(document.context.stream(data, { Type: 'XObject', Subtype: 'Image', ...dict } as never));
  page.node.setXObject(name('Pic'), ref);
  page.node.set(name('Contents'), document.context.register(document.context.stream('q 100 0 0 100 0 0 cm /Pic Do Q')));
};

describe('grayPdf', () => {
  it('keeps the text and drops the colours of text, shapes and forms', async () => {
    const { buffer, contents, gray, steps, pageCount, after } = await convert(async (document, page) => {
      const { context } = document;
      const font = await document.embedFont(StandardFonts.Helvetica);
      page.drawText('Red words', { font, size: 12, x: 10, y: 100 });
      const form = context.register(context.stream('0 0 1 rg 0 0 9 9 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9] }));
      page.node.setXObject(name('Fm'), form);
      page.node.addContentStream(context.register(context.stream('1 0 0 rg 5 5 20 20 re f /Fm Do')));
      page.node.set(name('Thumb'), context.register(context.stream('thumb', { Width: 1 })));
      const second = document.addPage([100, 100]);
      second.node.setXObject(name('Fm'), form);
      second.node.set(name('Contents'), context.register(context.stream('/Fm Do')));
    });
    expect(pageCount).toBe(2);
    expect(gray).toEqual({ changed: true, covered: 0, notes: 0 });
    expect(steps).toEqual([[0, 2], [1, 2], [2, 2]]);
    expect(contents[0]).toContain('0.299 g 5 5 20 20 re f');
    expect(contents.join()).not.toMatch(/rg/);
    const forms = after.getPages().map(({ node }) => node.Resources()!.lookup(name('XObject'), PDFDict).get(name('Fm')));
    expect(forms[0]).toBe(forms[1]);
    expect(text(decodePDFRawStream(after.context.lookup(forms[0]) as PDFRawStream).decode())).toBe('0.114 g 0 0 9 9 re f');
    expect(after.getPage(0).node.has(name('Thumb'))).toBe(false);
    const task = getDocument({ data: new Uint8Array(buffer), verbosity: 0 });
    const { items } = await (await (await task.promise).getPage(1)).getTextContent();
    expect(items.map((item) => ('str' in item ? item.str : '')).join('')).toBe('Red words');
    await task.destroy();
  });

  it.each([['baseline', BASELINE], ['progressive', PROGRESSIVE]])('turns a %s JPEG gray without re-encoding it', async (_, data) => {
    const { before, buffer, after } = await convert((document, page) => imageOn(page, document, { Width: 28, Height: 20, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' }, data));
    const stream = after.getPage(0).node.Resources()!.lookup(name('XObject'), PDFDict).lookup(name('Pic')) as PDFRawStream;
    expect(stream.dict.get(name('ColorSpace'))).toBe(name('DeviceGray'));
    const [colored, gray] = [await picture(before), await picture(new Uint8Array(buffer))];
    expect(gray).toHaveLength(560);
    expect(Math.max(...gray)).toBeGreaterThan(200);
    // 紅綠藍四捨五入與顏色減半會差一點點。
    expect(gray.reduce((sum, value, index) => sum + Math.abs(value - colored[index]!), 0) / 560).toBeLessThan(2.5);
  });

  it('turns raw and indexed pictures gray', async () => {
    const raw = await convert((document, page) => imageOn(page, document, { Width: 2, Height: 2, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }, Uint8Array.of(255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255)));
    expect(await picture(new Uint8Array(raw.buffer))).toEqual([76, 150, 29, 255]);
    const flipped = await convert((document, page) => imageOn(page, document, { Width: 1, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Decode: [1, 0, 1, 0, 1, 0] }, Uint8Array.of(0, 255, 255)));
    expect(await picture(new Uint8Array(flipped.buffer))).toEqual([76]);
    const indexed = await convert((document, page) => {
      const table = document.context.register(document.context.stream(Uint8Array.of(255, 0, 0, 0, 255, 0)));
      imageOn(page, document, { Width: 8, Height: 1, ColorSpace: ['Indexed', 'DeviceRGB', 1, table], BitsPerComponent: 1 }, Uint8Array.of(0b01010101));
    });
    expect(await picture(new Uint8Array(indexed.buffer))).toEqual([76, 150, 76, 150, 76, 150, 76, 150]);
  });

  it('moves a picture written inside the content to the resources', async () => {
    const { buffer, contents, gray } = await convert((document, page) => {
      page.node.set(name('Contents'), document.context.register(document.context.stream(bytes('q BI /W 2 /H 1 /BPC 8 /CS /RGB ID \xff\x00\x00\x00\x00\xff EI Q'))));
    });
    expect(contents[0]!.trim()).toBe('q /Inline0 Do Q');
    expect(gray).toMatchObject({ changed: true, covered: 0 });
    expect(await picture(new Uint8Array(buffer))).toEqual([76, 29]);
  });

  it('samples gradients', async () => {
    const { after, gray } = await convert((document, page) => {
      const { context } = document;
      const shading = context.register(context.obj({
        ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [0, 0, 100, 0], Background: [0, 1, 0], Function: { FunctionType: 2, Domain: [0, 1], C0: [1, 0, 0], C1: [1, 1, 1], N: 1 },
      }));
      page.node.Resources()!.set(name('Shading'), context.obj({ Sh: shading }));
      page.node.set(name('Contents'), context.register(context.stream('/Sh sh')));
    });
    expect(gray).toMatchObject({ changed: true, covered: 0 });
    const shading = after.getPage(0).node.Resources()!.lookup(name('Shading'), PDFDict).lookup(name('Sh'), PDFDict);
    expect(shading.get(name('ColorSpace'))).toBe(name('DeviceGray'));
    expect((shading.lookup(name('Background'), PDFArray).get(0) as PDFNumber).asNumber()).toBeCloseTo(0.587);
    const convertAt = readFunction(shading.get(name('Function')), after.context)!;
    expect(convertAt([0])[0]).toBeCloseTo(0.299, 2);
    expect(convertAt([0.5])[0]).toBeCloseTo(0.65, 2);
    expect(convertAt([1])[0]).toBe(1);
  });

  it('covers a page with a picture it cannot change', async () => {
    const { contents, gray, after } = await convert((document, page) => {
      imageOn(page, document, { Width: 1, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Mask: [0, 0, 0, 0, 0, 0] }, Uint8Array.of(255, 0, 0));
    });
    expect(gray).toEqual({ changed: true, covered: 1, notes: 0 });
    expect(contents[0]).toMatch(/^q\nq 100 0 0 100 0 0 cm \/Pic Do Q\s+Q\nq \/OnlyLight gs 1 g 0 0 200 200 re f Q\n$/);
    const state = after.getPage(0).node.Resources()!.lookup(name('ExtGState'), PDFDict).lookup(name('OnlyLight'), PDFDict);
    expect(state.get(name('BM'))).toBe(name('Color'));
  });

  it('covers a page it cannot read without touching what is there', async () => {
    const source = await PDFDocument.create({ updateMetadata: false });
    const { node } = source.addPage([80, 60]);
    node.set(name('Contents'), source.context.register(PDFRawStream.of(source.context.obj({ Filter: 'JBIG2Decode' }) as PDFDict, bytes('mystery'))));
    const { buffer, gray } = await grayPdf(new File([new Uint8Array(await source.save())], 'a.pdf'), () => undefined);
    expect(gray).toEqual({ changed: true, covered: 1, notes: 0 });
    const parts = (await PDFDocument.load(buffer)).getPage(0).node.lookup(name('Contents'), PDFArray);
    const read = (index: number) => text(decodePDFRawStream(parts.lookup(index) as PDFRawStream).decode());
    expect([read(0), text((parts.lookup(1) as PDFRawStream).contents), read(2)]).toEqual(['q\n', 'mystery', '\nQ\nq /OnlyLight gs 1 g 0 0 80 60 re f Q\n']);
  });

  it('changes the colours of notes and form fields', async () => {
    const { after, gray } = await convert((document, page) => {
      const { context, catalog } = document;
      page.drawRectangle({ x: 0, y: 0, width: 5, height: 5 });
      const look = context.register(context.stream('1 0 0 rg 0 0 9 9 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9] }));
      page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [0, 0, 9, 9], C: [1, 0, 0], AP: { N: look }, MK: { BG: [0, 1, 0] } })));
      page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [0, 0, 9, 9], DA: PDFString.of('/Helv 12 Tf 0 0 1 rg') })));
      catalog.set(name('AcroForm'), context.obj({ Fields: [], DA: PDFString.of('1 0 0 rg /Helv 0 Tf') }));
    });
    expect(gray).toEqual({ changed: true, covered: 0, notes: 0 });
    const [square, field] = after.getPage(0).node.Annots()!.asArray().map((ref) => after.context.lookup(ref, PDFDict));
    expect((square!.lookup(name('C'), PDFArray).get(0) as PDFNumber).asNumber()).toBeCloseTo(0.299);
    expect(square!.lookup(name('MK'), PDFDict).lookup(name('BG'), PDFArray).size()).toBe(1);
    expect(text(decodePDFRawStream(square!.lookup(name('AP'), PDFDict).lookup(name('N'), PDFStream) as PDFRawStream).decode())).toBe('0.299 g 0 0 9 9 re f');
    expect(field!.lookup(name('DA'), PDFString).asString()).toBe('/Helv 12 Tf 0.114 g');
    expect(after.catalog.lookup(name('AcroForm'), PDFDict).lookup(name('DA'), PDFString).asString()).toBe('0.299 g /Helv 0 Tf');
  });

  it('says when there was no colour to begin with', async () => {
    const { gray } = await convert(async (document, page) => {
      page.drawText('Plain', { font: await document.embedFont(StandardFonts.Helvetica), size: 12 });
      page.drawRectangle({ x: 0, y: 0, width: 10, height: 10 });
    });
    expect(gray).toEqual({ changed: false, covered: 0, notes: 0 });
  });

  it('explains when the file cannot be opened', async () => {
    await expect(grayPdf(new File(['nope'], 'x.pdf'), () => undefined)).rejects.toThrow(/x\.pdf/);
  });
});
