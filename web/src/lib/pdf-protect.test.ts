import {
  PDFDict, PDFDocument, PDFHexString, PDFInvalidObject, PDFName, PDFRef, PDFString, StandardFonts, type PDFContext,
} from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { composePdf } from './pdf-files';
import { protectPdf } from './pdf-protect';

const PASSWORD = 'Abc-123_xyz!';
const name = (value: string) => PDFName.of(value);
const latin = (bytes: ArrayBuffer) => new TextDecoder('latin1').decode(bytes);

async function sample(edit: (context: PDFContext, document: PDFDocument) => void = () => undefined, pages = 3) {
  const document = await PDFDocument.create({ updateMetadata: false });
  document.setTitle('Hidden title');
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= pages; page++) document.addPage([600, 800]).drawText(`Secret page ${page}`, { x: 50, y: 700, size: 20, font });
  const field = document.getForm().createTextField('person');
  field.setText('Hidden value');
  field.addToPage(document.getPage(0), { x: 50, y: 600 });
  await document.attach(new TextEncoder().encode('Hidden attachment'), 'note.txt', { description: 'Hidden note' });
  edit(document.context, document);
  return new File([new Uint8Array(await document.save({ useObjectStreams: false }))], 'contract.pdf');
}
const protect = async (file: File, password = PASSWORD) => protectPdf(file, password, () => undefined);
const open = (buffer: ArrayBuffer, password?: string) => getDocument({ data: new Uint8Array(buffer.slice(0)), password, verbosity: 0 }).promise;

describe('protectPdf', () => {
  it('opens only with the password, with everything still there', async () => {
    const { buffer, pageCount } = await protect(await sample());
    expect(pageCount).toBe(3);
    await expect(open(buffer)).rejects.toMatchObject({ name: 'PasswordException' });
    await expect(open(buffer, 'abc-123_xyz!')).rejects.toMatchObject({ name: 'PasswordException' });

    const pdf = await open(buffer, PASSWORD);
    expect(pdf.numPages).toBe(3);
    for (let page = 1; page <= 3; page++) {
      const { items } = await (await pdf.getPage(page)).getTextContent();
      expect(items.map((item) => ('str' in item ? item.str : '')).join('')).toBe(`Secret page ${page}`);
    }
    const { info } = await pdf.getMetadata();
    expect(info).toMatchObject({ Title: 'Hidden title', EncryptFilterName: 'Standard' });
    expect((await pdf.getFieldObjects())?.get('person')).toEqual(expect.arrayContaining([expect.objectContaining({ value: 'Hidden value' })]));
    const [[id, attachment]] = (await pdf.getAttachments())!;
    expect(attachment.filename).toBe('note.txt');
    expect(new TextDecoder().decode((await pdf.getAttachmentContent(id))!)).toBe('Hidden attachment');
    // 列印、複製與編輯等八種權限都開放。
    expect((await pdf.getPermissions())?.size).toBe(8);
  });

  it('leaves nothing readable, and never the password', async () => {
    const { buffer } = await protect(await sample());
    const all = latin(buffer);
    const hex = (text: string) => [...text].map((letter) => letter.charCodeAt(0).toString(16)).join('');
    for (const secret of ['Hidden', 'Secret', PASSWORD, 'person', 'note.txt']) {
      expect(all.includes(secret) || all.toLowerCase().includes(hex(secret)), secret).toBe(false);
    }
  });

  it('uses new keys every time', async () => {
    const file = await sample();
    const [first, second] = [latin((await protect(file)).buffer), latin((await protect(file)).buffer)];
    for (const key of ['U', 'UE', 'O', 'OE', 'Perms']) {
      const read = (text: string) => new RegExp(`/${key} <([0-9a-f]+)>`).exec(text)![1];
      expect(read(first)).toHaveLength({ U: 96, UE: 64, O: 96, OE: 64, Perms: 32 }[key]!);
      expect(read(first)).not.toBe(read(second));
    }
  });

  it('works with every accepted password length', async () => {
    const file = await sample(undefined, 1);
    for (const password of ['a', '12345678', '~'.repeat(127)]) {
      expect((await open((await protect(file, password)).buffer, password)).numPages).toBe(1);
    }
  });

  it('keeps large files small, handles numbered generations, and reports progress', async () => {
    const file = await sample((context, document) => {
      const extra = context.obj(Array.from({ length: 900 }, (_, index) => context.register(context.obj({ Index: index, Text: PDFString.of(`Hidden ${index}`) }))));
      document.catalog.set(name('Extra'), extra);
      document.catalog.set(name('Extensions'), context.obj({ ABCD: { BaseVersion: '1.7', ExtensionLevel: 1 } }));
      // 改過很多次的檔案會有第二代的物件，不能和其他物件放在一起。
      const old = PDFRef.of(5000, 2);
      context.assign(old, context.obj({ Text: PDFHexString.fromText('Hidden old'), Nested: [PDFString.of('Hidden deep')] }));
      document.catalog.set(name('Old'), old);
    });
    const seen: number[] = [];
    const { buffer } = await protectPdf(file, PASSWORD, (done, total) => seen.push(done / total));
    expect(buffer.byteLength).toBeLessThan(file.size / 2);
    expect(latin(buffer)).not.toContain('Hidden');
    expect(latin(buffer)).toMatch(/5000 2 obj\n<<\n\/Text <[0-9a-f]{64,}>\n\/Nested \[ <[0-9a-f]{64}> \]/);
    expect(seen.length).toBeLessThanOrEqual(100);
    expect([seen.at(-1), [...seen].sort((a, b) => a - b)]).toEqual([1, seen]);
    expect((await open(buffer, PASSWORD)).numPages).toBe(3);
  });

  it('refuses files it cannot fully encrypt', async () => {
    const broken = await sample((context) => { context.register(PDFInvalidObject.of(new TextEncoder().encode('<< /Broken ( >>'))); });
    await expect(protect(broken)).rejects.toThrow('contract.pdf：檔案有一部分損壞，不能加密碼');
    await expect(protect(new File(['not a pdf'], 'fake.pdf'))).rejects.toThrow('fake.pdf：無法讀取 PDF，請檢查檔案是否完整');

    const locked = new File([(await protect(await sample())).buffer], 'locked.pdf');
    await expect(protect(locked)).rejects.toThrow('locked.pdf：這份 PDF 有密碼或限制，請先用「PDF 解除密碼」');
    await expect(composePdf([{ file: locked, range: '' }])).rejects.toThrow('locked.pdf：這份 PDF 有密碼或限制，請先用「PDF 解除密碼」');
  });
});

it('declares the encryption on top of any extension already listed', async () => {
  const { buffer } = await protect(await sample((context, document) => {
    document.catalog.set(name('Extensions'), context.register(context.obj({ ABCD: { ExtensionLevel: 1 } })));
  }));
  const document = await PDFDocument.load(buffer, { ignoreEncryption: true, updateMetadata: false }).catch(() => null);
  // 內容已加密，只能從外面確認加密設定。
  expect(document?.context.trailerInfo.Encrypt).toBeInstanceOf(PDFRef);
  expect(document?.context.lookup(document.context.trailerInfo.Encrypt!, PDFDict).get(name('R'))?.toString()).toBe('6');
});
