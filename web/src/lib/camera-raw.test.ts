import { describe, expect, it } from 'vitest';
import { embeddedJpegs, readCameraRaw, readRawInfo } from './camera-raw';
import { about, be16, frame, jpeg, PLACE, SCAN, segment, SHOT, text, tiff, type Tag } from './camera-raw.fixtures';
import { readTaken } from './shot-info';

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
const read = (bytes: number[]) => {
  const all = Uint8Array.from(bytes);
  return readCameraRaw(new Blob([all]), all);
};
const latin = (bytes: Uint8Array) => String.fromCharCode(...bytes);

describe('the photo inside a RAW file', () => {
  const lossless = jpeg(6000, 4000, { marker: 0xc3 });
  const thumbnail = segment(0xe1, [...text('Exif\0\0'), ...tiff([]), ...jpeg(160, 120)]);

  it('takes the largest one the browser can open, without touching the picture itself', async () => {
    const found = read([...tiff(about(1)), ...jpeg(320, 213), 7, 7, ...lossless, ...jpeg(5984, 3990, { extra: thumbnail }), 0, 0])!;
    expect([found.width, found.height, found.full]).toEqual([5984, 3990, null]);
    const clean = await bytesOf(found.clean);
    expect([...clean]).toEqual(jpeg(5984, 3990));
    expect(embeddedJpegs(await bytesOf(found.small)).map(({ width }) => width)).toEqual([320]);
    expect(found.photo.type).toBe('image/jpeg');
  });

  it('keeps when, how and with what it was taken, but never where, whose or which body', async () => {
    const found = read([...tiff(about(8), { big: true }), ...jpeg(1616, 1080)])!;
    // 直拍的照片，寬高是轉正以後的。
    expect([found.width, found.height, found.full]).toEqual([1080, 1616, { width: 4000, height: 6000 }]);
    const photo = await bytesOf(found.photo);
    for (const kept of ['Example One', '2026:12:25 14:03:22', '+08:00', '50mm F1.8']) expect(latin(photo)).toContain(kept);
    for (const gone of ['SN-123456', 'Somebody']) expect(latin(photo)).not.toContain(gone);
    expect(readRawInfo(Uint8Array.from([...tiff(about(8)), ...jpeg(1616, 1080)])).place).toEqual([-25041667, 121500000]);
    expect(readRawInfo(photo.subarray(12)).place).toBeNull();

    const clean = await bytesOf(found.clean);
    expect(latin(clean)).not.toContain('Example');
    // 只留方向：一個欄位，值是 8。
    expect([...clean.subarray(2, 38)]).toEqual(segment(0xe1, [...text('Exif\0\0'), ...tiff([[0x112, 3, [8]]])]));
  });

  it('writes a record other programs read the same way', async () => {
    const photo = await bytesOf(read([...tiff(about(6)), ...jpeg(1616, 1080)])!.photo);
    const written = tiff([[0x10f, 2, 'Example'], [0x110, 2, 'Example One'], [0x112, 3, [6]]]);
    // 廠牌、型號與方向的內容一樣，後面多了指到曝光那一組的位置。
    expect(latin(photo)).toContain(latin(Uint8Array.from(written.slice(0, 8))));
    expect(readTaken(photo.subarray(12))).toBe('2026:12:25 14:03:22');
    const view = new DataView(photo.buffer, 12);
    const count = view.getUint16(8, true);
    const ids = Array.from({ length: count }, (_, index) => view.getUint16(10 + index * 12, true));
    expect(ids).toEqual([0x10f, 0x110, 0x112, 0x8769]);
    const shot = view.getUint32(10 + 3 * 12 + 8, true);
    const tags = new Map(Array.from({ length: view.getUint16(shot, true) }, (_, index) => {
      const at = shot + 2 + index * 12;
      return [view.getUint16(at, true), at] as const;
    }));
    const pair = (id: number) => [0, 4].map((offset) => view.getInt32(view.getUint32(tags.get(id)! + 8, true) + offset, true));
    expect([pair(0x829a), pair(0x829d), pair(0x9204)]).toEqual([[1, 250], [28, 10], [-1, 3]]);
    expect([...tags.keys()]).toEqual([...tags.keys()].sort((a, b) => a - b));
  });

  it('adds the missing end when the file says how long the photo is, and gives up on half a download', async () => {
    const open = jpeg(4000, 3000, { end: [] });
    const start = tiff([...about(1), [0x201, 4, [open.length]]]);
    const found = read([...start, ...open])!;
    expect([...await bytesOf(found.clean)]).toEqual(jpeg(4000, 3000));
    expect(read([...tiff(about(1)), ...open])).toBeNull();
    expect(read([...tiff(about(1)), ...jpeg(4000, 3000).slice(0, 30)])).toBeNull();
  });

  it('does not mistake thumbnails or the tiles of a DNG for a photo', () => {
    expect(read([...tiff(about(1)), ...jpeg(320, 240)])).toBeNull();
    const tiles = Array.from({ length: 6 }, () => jpeg(1024, 1024)).flat();
    expect(read([...tiff(about(1)), ...tiles])).toBeNull();
    expect(read([...tiff(about(1)), ...tiles, ...jpeg(1000, 700)])!.width).toBe(1000);
    // 12 位元與黑白的瀏覽器打不開，或不是照片。
    expect(embeddedJpegs(Uint8Array.from([0xff, 0xd8, ...frame(0xc1, 4000, 3000, 12), ...SCAN, 1, 0xff, 0xd9]))).toEqual([]);
    expect(embeddedJpegs(Uint8Array.from([0xff, 0xd8, ...frame(0xc0, 4000, 3000, 8, 1), ...SCAN, 1, 0xff, 0xd9]))).toEqual([]);
  });

  it('labels Adobe RGB photos so they do not look faded, unless they already say so', async () => {
    const wide: Tag[] = [...SHOT, [0xa001, 3, [0xffff]], [0xa005, 4, [[1, 2, 'R03']]]];
    const photo = await bytesOf(read([...tiff(about(1, wide)), ...jpeg(4000, 3000)])!.clean);
    const at = latin(photo).indexOf('ICC_PROFILE\0') + 14;
    const profile = new DataView(photo.buffer, at);
    const size = profile.getUint32(0);
    expect([latin(photo).slice(at + 36, at + 40), profile.getUint32(128), photo[at - 2], photo[at - 1]]).toEqual(['acsp', 9, 1, 1]);
    expect([...photo.subarray(at + size)]).toEqual(jpeg(4000, 3000).slice(2));
    // 三原色加起來要是 D50 的白色。
    const xyz = (tag: string) => {
      const entry = latin(photo.subarray(at + 132, at + 132 + 9 * 12)).indexOf(tag) + 132;
      const from = profile.getUint32(entry + 4) + 8;
      return [0, 4, 8].map((offset) => profile.getInt32(from + offset) / 65_536);
    };
    const white = ['rXYZ', 'gXYZ', 'bXYZ'].map(xyz).reduce((sum, one) => sum.map((value, index) => value + one[index]!));
    [0.9642, 1, 0.8249].forEach((value, index) => expect(white[index]).toBeCloseTo(value, 3));

    const own = segment(0xe2, [...text('ICC_PROFILE\0'), 1, 1, 42]);
    expect([...await bytesOf(read([...tiff(about(1, wide)), ...jpeg(4000, 3000, { extra: own })])!.clean)]).toEqual(jpeg(4000, 3000, { extra: own }));
    expect([...await bytesOf(read([...tiff(about(1)), ...jpeg(4000, 3000)])!.clean)]).toEqual(jpeg(4000, 3000));
  });
});

describe('what a RAW file says about the shot', () => {
  it('finds the separate records of a CR3', () => {
    const box = (name: string, data: number[]) => [0, 0, 0, 0, ...text(name), ...data];
    const bytes = Uint8Array.from([
      ...box('ftyp', text('crx ')), ...box('CMT1', tiff([[0x110, 2, 'Example Three'], [0x112, 3, [6]]])), ...box('CMT2', tiff(SHOT)), ...box('CMT4', tiff(PLACE)), ...jpeg(6000, 4000)]);
    const { photo, place, record } = readRawInfo(bytes);
    expect([photo, place]).toEqual([{ width: 4000, height: 6000 }, [-25041667, 121500000]]);
    expect(latin(record)).toContain('Example Three');
    expect(readTaken(bytes)).toBe('2026:12:25 14:03:22');
  });

  it('knows the sizes Fujifilm and Panasonic write their own way', () => {
    const inside = segment(0xe1, [...text('Exif\0\0'), ...tiff(about(1).filter(([id]) => id > 0x101))]);
    const fuji = [...text('FUJIFILMCCD-RAW '), ...Array<number>(76).fill(0), 0, 0, 0, 96, 0, 0, 0, 2, 1, 0x21, 0, 2, 5, 5, 1, 0, 0, 4, ...be16(4000), ...be16(6000)];
    const bytes = Uint8Array.from([...fuji, ...jpeg(1920, 1280, { extra: inside })]);
    expect(readRawInfo(bytes)).toMatchObject({ photo: { width: 1920, height: 1280 }, full: { width: 6000, height: 4000 } });
    // 只讀開頭時照片不完整，時間還是找得到。
    expect(readTaken(bytes.subarray(0, fuji.length + inside.length + 4))).toBe('2026:12:25 14:03:22');

    const panasonic = tiff([[4, 3, [4]], [5, 3, [8]], [6, 3, [3452]], [7, 3, [4600]], [0x112, 3, [1]]], { magic: 0x55 });
    expect(readRawInfo(Uint8Array.from([...panasonic, ...jpeg(1920, 1440)])).full).toEqual({ width: 4592, height: 3448 });
  });

  it('still tells the time and camera when there is no photo inside', () => {
    const { photo, full, record } = readRawInfo(Uint8Array.from(tiff(about(1))));
    expect([photo, full]).toEqual([null, { width: 6000, height: 4000 }]);
    expect(latin(record)).toContain('Example One');
  });

  it('ignores clocks that were never set and files that are something else', () => {
    expect(readTaken(Uint8Array.from(tiff([[0x132, 2, '0000:00:00 00:00:00']])))).toBe('');
    for (const bytes of [[], [0xd8], text('II'), text('hello, this is not a photo'), [...text('II'), 42, 0, 255, 255, 255, 255]]) {
      expect(readTaken(Uint8Array.from(bytes))).toBe('');
      expect(read(bytes)).toBeNull();
    }
  });
});
