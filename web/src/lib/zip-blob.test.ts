import { crc32 } from 'node:zlib';
import { expect, it } from 'vitest';
import { zipBlobs } from './zip-blob';

const text = (value: string) => new Blob([value]);

it('writes an archive with the contents, names and checksums in place', async () => {
  const large = new Uint8Array(5 * 1024 * 1024).map((_, index) => index * 31);
  const zip = new Uint8Array(await (await zipBlobs([{ name: '影片 1.mp4', blob: new Blob([large]) }, { name: 'a/b.txt', blob: text('hello') }])).arrayBuffer());
  const view = new DataView(zip.buffer);
  const nameBytes = new TextEncoder().encode('影片 1.mp4').length;
  expect(view.getUint32(14, true)).toBe(crc32(large));
  expect(view.getUint32(18, true)).toBe(large.length);
  // 第二個檔案接在第一個後面，斜線不會變成資料夾。
  const second = 30 + nameBytes + large.length;
  expect(view.getUint32(second, true)).toBe(0x04034b50);
  expect(new TextDecoder().decode(zip.subarray(second + 30))).toMatch(/^a_b\.txthello/);
  const end = zip.length - 22;
  expect([view.getUint32(end, true), view.getUint16(end + 10, true)]).toEqual([0x06054b50, 2]);
  const directory = view.getUint32(end + 16, true);
  expect(directory + view.getUint32(end + 12, true)).toBe(end);
  expect(view.getUint32(directory + 46 + nameBytes + 42, true)).toBe(second);
});
