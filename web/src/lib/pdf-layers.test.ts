import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, type PDFObject } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { arrangePdf, composePdf, splitPdf } from './pdf-files';
import { sideBySidePdf } from './pdf-side-by-side';

const name = (value: string) => PDFName.of(value);
type Literal = Parameters<PDFDocument['context']['obj']>[0];
const DOT = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (char) => char.charCodeAt(0));

/** 每一頁用幾個圖層；`settings` 用圖層的名稱寫。 */
async function layered(pages: string[][], settings: (of: (label: string) => PDFObject) => Record<string, unknown>) {
  const document = await PDFDocument.create({ updateMetadata: false });
  const { context, catalog } = document;
  const refs = new Map([...new Set(pages.flat())].map((label) => [label, context.register(context.obj({ Type: 'OCG', Name: PDFString.of(label) }))]));
  for (const labels of pages) {
    const page = document.addPage([100, 100]);
    page.node.set(name('Contents'), context.register(context.stream(labels.map((_, at) => `/OC /L${at} BDC 0 0 9 9 re f EMC`).join(' '))));
    page.node.set(name('Resources'), context.obj({ Properties: Object.fromEntries(labels.map((label, at) => [`L${at}`, refs.get(label)!])) }));
  }
  catalog.set(name('OCProperties'), context.obj({ OCGs: [...refs.values()], D: settings((label) => refs.get(label)!) } as Literal));
  return new File([new Uint8Array(await document.save())], 'a.pdf');
}

/** 有哪些圖層、預設藏起哪些，以及面板上的分組。 */
async function read(buffer: ArrayBuffer) {
  const { catalog, context } = await PDFDocument.load(buffer.slice(0));
  const layers = catalog.lookupMaybe(name('OCProperties'), PDFDict);
  if (!layers) return null;
  const show = (value: PDFObject | undefined): unknown => {
    const target = context.lookup(value);
    if (target instanceof PDFArray) return target.asArray().map(show);
    if (target instanceof PDFDict) return target.has(name('OCGs')) ? [String(target.lookup(name('Event'))), show(target.get(name('OCGs')))] : show(target.get(name('Name')));
    return target instanceof PDFString ? target.asString() : undefined;
  };
  const settings = layers.lookup(name('D'), PDFDict);
  return Object.fromEntries([['all', show(layers.get(name('OCGs')))], ...settings.entries().map(([key, value]) => [String(key).slice(1), show(value)])]);
}

describe('layers when pages are copied', () => {
  it('stay hidden after merging, also when a file lists only what to show', async () => {
    const a = await layered([['draft', 'final']], (of) => ({ OFF: [of('draft')], Order: [PDFString.of('Group'), [of('draft'), of('final')]] }));
    const b = await layered([['zh', 'en', 'notes']], (of) => ({ BaseState: 'OFF', ON: [of('zh')], RBGroups: [[of('zh'), of('en')]], AS: [{ Event: 'Print', Category: ['Print'], OCGs: [of('notes')] }] }));
    const { buffer } = await composePdf([{ file: a, range: '' }, { file: b, range: '' }]);
    expect(await read(buffer)).toEqual({
      all: ['final', 'draft', 'notes', 'en', 'zh'], OFF: ['draft', 'en', 'notes'], Order: ['Group', ['draft', 'final']], RBGroups: [['zh', 'en']], AS: [['/Print', ['notes']]],
    });
  });

  it('come along only with the pages that use them', async () => {
    const file = await layered([['cover'], ['secret', 'cover'], []], (of) => ({ OFF: [of('secret')], Order: [of('cover'), [PDFString.of('Inside'), of('secret')]] }));
    const parts = await splitPdf(file, [{ first: 0, last: 0 }, { first: 1, last: 1 }, { first: 2, last: 2 }], () => undefined);
    expect(await Promise.all(parts.map(read))).toEqual([
      { all: ['cover'], Order: ['cover'] },
      { all: ['cover', 'secret'], OFF: ['secret'], Order: ['cover', ['Inside', 'secret']] },
      null,
    ]);
    expect(new TextDecoder('latin1').decode(parts[0])).not.toContain('CarriedLayers');
    const twice = await arrangePdf([file], [{ file: 0, page: 1, turn: 0 }, { file: 0, page: 1, turn: 90 }]);
    expect(await read(twice.buffer)).toMatchObject({ all: ['cover', 'secret'], OFF: ['secret'] });
  });

  it('stay hidden on both sides of a comparison', async () => {
    const before = await layered([['old', 'oldDraft']], (of) => ({ BaseState: 'OFF', ON: [of('old')] }));
    const after = await layered([['new', 'newDraft']], (of) => ({ OFF: [of('newDraft')] }));
    const label = DOT.slice().buffer;
    const { buffer } = await sideBySidePdf(before, after, { sheets: [{ old: { page: 0, marks: [] }, new: { page: 0, marks: [] } }], labels: { old: label, new: label, missing: label } }, () => undefined);
    expect(await read(buffer)).toMatchObject({ OFF: ['oldDraft', 'newDraft'] });
  });
});
