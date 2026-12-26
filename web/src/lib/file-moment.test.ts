import { expect, it } from 'vitest';
import type { InspectReport } from '../types';
import { rawFile } from './camera-raw.fixtures';
import { momentFromExif, momentFromName, readMoment, writeDate, writeTime } from './file-moment';

const stamp = (date: Date | null) => date && `${writeDate(date, 'dash')} ${writeTime(date)}`;
const reports = (dateTime: string | null) => () => ({ dateTime }) as InspectReport;

it.each([
  ['2026:12:25 14:03:22', '2026-12-25 140322'],
  ['2026-12-25', '2026-12-25 000000'],
  ['0000:00:00 00:00:00', null],
  ['2026:02:30 10:00:00', null],
  ['2026:12:25 99:99:99', '2026-12-25 000000'],
  [null, null],
])('reads the camera date %s', (text, expected) => expect(stamp(momentFromExif(text))).toBe(expected));

it.each([
  ['IMG_20261225_140322.jpg', '2026-12-25 140322'],
  ['PXL_20261225_060322123.jpg', '2026-12-25 060322'],
  ['20261225_140322(0).jpg', '2026-12-25 140322'],
  ['VID-20261225-WA0003.mp4', '2026-12-25 000000'],
  ['Screenshot 2026-12-25 at 14.03.22.png', '2026-12-25 140322'],
  ['螢幕擷取畫面 2026-12-25 140322.png', '2026-12-25 140322'],
  ['signal-2026-12-25-14-03-22-123.jpg', '2026-12-25 140322'],
  ['2026年12月25日聚餐.jpg', '2026-12-25 000000'],
  ['旅行2026.12.25.jpg', '2026-12-25 000000'],
  ['DSC_1234.jpg', null],
  ['訂單20261399.pdf', null],
  ['0920261225.jpg', null],
  ['1920x1080.png', null],
])('reads the date in the name %s', (name, expected) => expect(stamp(momentFromName(name))).toBe(expected));

it('reads the milliseconds some chat apps use as a name', () => {
  const at = Date.UTC(2026, 11, 25, 6, 3, 22);
  expect(momentFromName(`${at}.jpg`)?.getTime()).toBe(at);
});

it('trusts the camera first, then the name, and the file date last', async () => {
  const lastModified = new Date(2020, 0, 2, 3, 4, 5).getTime();
  const photo = new File(['x'], 'IMG_20261225_140322.jpg', { lastModified });
  const read = async (file: File, dateTime: string | null) => {
    const { date, from } = await readMoment(file, reports(dateTime));
    return [stamp(date), from];
  };
  expect(await read(photo, '2024:01:02 03:04:05')).toEqual(['2024-01-02 030405', 'taken']);
  expect(await read(photo, null)).toEqual(['2026-12-25 140322', 'name']);
  expect(await read(new File(['x'], 'a.pdf', { lastModified }), '2024:01:02 03:04:05')).toEqual(['2020-01-02 030405', 'file']);
  expect(await readMoment(new File(['x'], 'broken.jpg', { lastModified }), () => { throw new Error('bad'); })).toMatchObject({ from: 'file' });
});

it('reads when a RAW was taken without the help of the photo reader', async () => {
  const { date, from } = await readMoment(rawFile('IMG_1.CR2', [6000, 4000]), () => { throw new Error('not asked'); });
  expect([stamp(date), from]).toEqual(['2026-12-25 140322', 'taken']);
  expect(await readMoment(new File(['x'], 'IMG_20250101_010203.dng'), reports('2024:01:02 03:04:05'))).toMatchObject({ from: 'name' });
});

it('writes the date in every style', () => {
  const date = new Date(2026, 0, 5, 7, 8, 9);
  expect((['plain', 'dash', 'dot', 'words', 'roc'] as const).map((style) => writeDate(date, style))).toEqual(['20260105', '2026-01-05', '2026.01.05', '2026年1月5日', '1150105']);
  expect(writeTime(date)).toBe('070809');
});
