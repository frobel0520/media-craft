import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPsd, isRaw, isTiff, matchesAccept, PHOTO_ACCEPT, pickerAccept, PSD_MAX_BYTES, RAW_ACCEPT, RAW_MAX_BYTES, sortFiles } from './file-accept';

const file = (name: string, type = '', size = 10) => new File([new Uint8Array(size)], name, { type });
const rules = {
  accepts: (item: File) => matchesAccept(item, 'image/png,.jpg'),
  formats: 'JPEG、PNG',
  multiple: true,
  maxBytes: 1024 * 1024,
};

describe('matchesAccept', () => {
  it.each([
    ['photo.JPG', '', '.jpg,image/png', true],
    ['photo', 'image/png', '.jpg, image/png', true],
    ['song.xyz', 'audio/flac', 'audio/*', true],
    ['photo.jpg.txt', 'text/plain', '.jpg,image/*', false],
    ['clip', 'imagexpng', 'image/*', false],
    ['clip', '', 'image/png,', false],
  ])('%s (%s) against %s', (name, type, accept, expected) => {
    expect(matchesAccept({ name, type }, accept)).toBe(expected);
  });
});

it.each([['scan.TIF', ''], ['fax.tiff', ''], ['scan', 'image/tiff']])('takes %s (%s) as a picture that has to be converted first', (name, type) => {
  expect([isTiff({ name, type }), matchesAccept({ name, type }, PHOTO_ACCEPT)]).toEqual([true, true]);
});

it.each([['poster.PSD', ''], ['huge.psb', ''], ['poster', 'image/vnd.adobe.photoshop']])('takes %s (%s) as a Photoshop file', (name, type) => {
  expect([isPsd({ name, type }), matchesAccept({ name, type }, PHOTO_ACCEPT)]).toEqual([true, true]);
});

describe('RAW files', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('are pictures by their name alone, because browsers do not know the type', () => {
    for (const name of ['a.CR3', 'b.nef', 'c.Arw', 'd.dng']) expect([isRaw({ name, type: '' }), matchesAccept({ name, type: '' }, PHOTO_ACCEPT)]).toEqual([true, true]);
    expect(isRaw({ name: 'nef.jpg', type: 'image/jpeg' })).toBe(false);
  });

  it('are left out of the list a phone uses to decide whether to open the photo album', () => {
    const device = (matches: boolean) => vi.stubGlobal('window', { matchMedia: () => ({ matches }) });
    device(true);
    expect(pickerAccept(PHOTO_ACCEPT)).toContain('.nef');
    device(false);
    expect(pickerAccept(PHOTO_ACCEPT)).not.toContain('.nef');
    expect(pickerAccept(PHOTO_ACCEPT)).toMatch(/image\/tiff,\.psd,image\/vnd\.adobe\.photoshop,image\/x-photoshop$/);
    expect(pickerAccept(RAW_ACCEPT)).toBe(RAW_ACCEPT);
  });

  it('may be larger than the photos a tool takes, since only the photo inside is used', () => {
    const sized = (name: string, size: number) => ({ name, type: '', size }) as File;
    const raw = { ...rules, accepts: () => true };
    expect(sortFiles([sized('a.nef', 60 * 1024 * 1024)], raw).notice).toBe('');
    expect(sortFiles([sized('a.nef', RAW_MAX_BYTES + 1)], raw).notice).toBe('「a.nef」超過 400 MB，無法加入。');
    expect(sortFiles([sized('poster.PSB', 2_000_000_000)], raw).notice).toBe('');
    expect(sortFiles([sized('poster.psb', PSD_MAX_BYTES + 1)], raw).notice).toBe('「poster.psb」超過 4 GB，無法加入。');
  });
});

describe('sortFiles', () => {
  it('stays quiet when every file can be used', () => {
    expect(sortFiles([file('a.jpg'), file('b', 'image/png')], rules)).toMatchObject({ notice: '', accepted: { length: 2 } });
  });

  it('keeps the usable files and explains each reason for the rest', () => {
    const { accepted, notice } = sortFiles(
      [file('a.jpg'), file('memo.docx'), file('IMG_1.HEIC'), file('big.jpg', '', 1024 * 1024 + 1), file('zero.jpg', '', 0)],
      rules,
    );
    expect(accepted.map(({ name }) => name)).toEqual(['a.jpg']);
    expect(notice).toBe(
      '無法加入「memo.docx」、「IMG_1.HEIC」，這裡支援 JPEG、PNG。HEIC 照片請先轉成 JPEG。「big.jpg」超過 1 MB，無法加入。「zero.jpg」沒有內容，無法加入。',
    );
  });

  it('shortens a long list of names', () => {
    const { notice } = sortFiles(['1.txt', '2.txt', '3.txt', '4.txt'].map((name) => file(name)), rules);
    expect(notice).toContain('「1.txt」、「2.txt」、「3.txt」等 4 個檔案');
  });

  it('says which file is used when only one can be processed', () => {
    const { accepted, notice } = sortFiles([file('memo.docx'), file('a.jpg'), file('b.jpg')], { ...rules, multiple: false });
    expect(accepted.map(({ name }) => name)).toEqual(['a.jpg']);
    expect(notice).toContain('一次處理一個檔案，已使用「a.jpg」。');
  });
});
