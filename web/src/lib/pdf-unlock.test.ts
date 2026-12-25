import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it, vi } from 'vitest';
import { protectPdf } from './pdf-protect';
import { readPdfLock, unlockPdf } from './pdf-unlock';

/** 用其他軟體（qpdf）加密的合成檔，內容都一樣。 */
const fixture = async (name: string) => new File([new Uint8Array(await readFile(`src/lib/fixtures/${name}.pdf`))], `${name}.pdf`);
const unlock = (file: File, password: string) => unlockPdf(file, password, () => undefined);

async function readAll(buffer: ArrayBuffer) {
  const pdf = await getDocument({ data: new Uint8Array(buffer.slice(0)), verbosity: 0 }).promise;
  const { info } = await pdf.getMetadata();
  const { items } = await (await pdf.getPage(1)).getTextContent();
  const [id, { filename }] = [...(await pdf.getAttachments())!][0]!;
  return {
    pages: pdf.numPages, title: (info as { Title?: string }).Title, locked: (info as { EncryptFilterName?: string }).EncryptFilterName ?? null,
    text: items.map((item) => ('str' in item ? item.str : '')).join(''), filename, attachment: new TextDecoder().decode((await pdf.getAttachmentContent(id))!),
  };
}
const WHOLE = { pages: 1, title: '秘密 Title', locked: null, text: 'Secret page', filename: 'note.txt', attachment: 'Hidden attachment' };

describe('unlockPdf', () => {
  it.each([
    ['locked-rc4-40', 'open-me', true], ['locked-rc4-128', 'café', false], ['locked-aes-128', 'open-me', true],
    ['locked-aes-256-r5', 'open-me', false], ['locked-aes-256', '密碼', false],
  ])('opens %s with either password and nothing else', async (name, password, limited) => {
    const file = await fixture(name);
    expect(await readPdfLock(file)).toBe('password');
    for (const each of [password, 'owner-1']) {
      const { buffer, ...rest } = await unlock(file, each);
      expect(rest).toEqual({ pageCount: 1, signed: false, limited });
      expect(await readAll(buffer)).toEqual(WHOLE);
    }
    for (const wrong of ['', 'open-m', 'Open-me']) await expect(unlock(file, wrong)).rejects.toThrow(`${name}.pdf：密碼不對`);
  });

  it('asks for the owner password when only printing or editing is limited', async () => {
    const file = await fixture('limited-aes-128');
    expect(await readPdfLock(file)).toBe('limits');
    await expect(unlock(file, 'open-me')).rejects.toThrow('密碼不對');
    const { buffer, limited } = await unlock(file, 'owner-1');
    expect(limited).toBe(true);
    expect(await readAll(buffer)).toEqual(WHOLE);
  });

  it('undoes our own password', async () => {
    const document = await PDFDocument.create({ updateMetadata: false });
    document.addPage([300, 200]);
    document.setTitle('Mine');
    // 簽章的內容不加密，解開時也不能動。
    const signature = document.context.register(document.context.obj({ Type: 'Sig', ByteRange: [0, 1, 2, 3], Contents: PDFHexString.of('00ff'), Reason: PDFString.of('Because') }));
    document.catalog.set(PDFName.of('Mark'), signature);
    const plain = new File([new Uint8Array(await document.save())], 'mine.pdf');
    expect(await readPdfLock(plain)).toBe('none');
    await expect(unlock(plain, 'x')).rejects.toThrow('mine.pdf：這份 PDF 沒有密碼');

    const onProgress = vi.fn();
    const locked = new File([(await protectPdf(plain, 'Abc-123_xyz!', () => undefined)).buffer], 'mine.pdf');
    const { buffer, signed, limited } = await unlockPdf(locked, 'Abc-123_xyz!', onProgress);
    expect([signed, limited, onProgress.mock.lastCall]).toEqual([true, false, [100, 100]]);
    const opened = await PDFDocument.load(buffer, { updateMetadata: false });
    expect(opened.getTitle()).toBe('Mine');
    expect(opened.context.trailerInfo.Encrypt).toBeUndefined();
  });

  it('explains files it cannot read', async () => {
    await expect(readPdfLock(new File(['not a pdf'], 'fake.pdf'))).rejects.toThrow('fake.pdf：無法讀取 PDF，請檢查檔案是否完整');
    const text = new TextDecoder('latin1').decode(await (await fixture('locked-rc4-40')).arrayBuffer()).replace('/Filter /Standard', '/Filter /Adobe.PS');
    const other = new File([Uint8Array.from(text, (letter) => letter.charCodeAt(0))], 'other.pdf');
    await expect(readPdfLock(other)).rejects.toThrow('other.pdf：這份 PDF 用憑證加密，不是用密碼，不能解除');
  });
});
