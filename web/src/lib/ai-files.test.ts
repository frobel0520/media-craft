import { expect, it } from 'vitest';
import { openAis } from './ai-files';

it('turns Illustrator files into the PDF they are, and says which ones are not', async () => {
  const [logo, other, old] = [new File(['%PDF-1.6\nabc'], 'logo.AI', { lastModified: 5 }), new File(['x'], 'b.pdf'), new File(['%!PS-Adobe-3.0'], 'old.ai')];
  const { files, problems } = await openAis([logo, other, old]);
  expect(files.map(({ name }) => name)).toEqual(['logo.pdf', 'b.pdf']);
  expect([files[0]!.type, files[0]!.lastModified, await files[0]!.text(), files[1] === other]).toEqual(['application/pdf', 5, '%PDF-1.6\nabc', true]);
  expect(problems).toEqual(['「old.ai」裡面沒有 PDF，打不開。在 Illustrator 存檔時勾選「建立 PDF 相容檔案」再試一次。']);
});
