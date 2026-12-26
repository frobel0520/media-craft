import { expect, it } from 'vitest';
import { rawFile, tiff } from './camera-raw.fixtures';
import { RAW_MAX_BYTES } from './file-accept';
import { openRaw, openRaws } from './raw-files';

const empty = (name: string) => new File([Uint8Array.from(tiff([]))], name);

it('turns RAW files into photos, keeps the rest and the order, and says what it did', async () => {
  const [photo, seen] = [new File(['x'], 'photo.png', { type: 'image/png' }), [] as number[]];
  const { files, notes, problems } = await openRaws([rawFile('IMG_1.CR3', [6000, 4000]), photo, rawFile('b.arw', [1616, 1080], { orientation: 6 }), empty('c.dng')], (percent) => seen.push(percent));
  expect(files.map(({ name, type }) => [name, type])).toEqual([['IMG_1.jpg', 'image/jpeg'], ['photo.png', 'image/png'], ['b.jpg', 'image/jpeg']]);
  expect(files[1]).toBe(photo);
  expect(files[0]!.lastModified).toBe(5);
  expect(notes).toEqual(['已取出「IMG_1.CR3」、「b.arw」裡相機存好的 JPEG。', '「b.arw」裡的照片比 RAW 小，只有 1,080 × 1,616。']);
  expect(problems).toEqual(['「c.dng」裡面找不到相機存好的照片，可能是檔案不完整，或這款相機沒有存。可以用相機附的軟體匯出 JPEG。']);
  expect(seen).toEqual([33, 66, 100]);
});

it('sums up when many are smaller, and has nothing to say when none worked', async () => {
  const { notes } = await openRaws(Array.from({ length: 5 }, (_, index) => rawFile(`${index}.arw`, [1616, 1080])));
  expect(notes).toEqual(['已取出「0.arw」、「1.arw」、「2.arw」等 5 個檔案裡相機存好的 JPEG。', '有 5 張比 RAW 小，因為相機只存了較小的照片。']);
  expect(await openRaws([empty('c.dng')])).toMatchObject({ files: [], notes: [] });
});

it('refuses what would not fit in memory', async () => {
  const huge = { name: 'huge.iiq', size: RAW_MAX_BYTES + 1 } as File;
  await expect(openRaw(huge)).rejects.toThrow('超過 400 MB');
});
