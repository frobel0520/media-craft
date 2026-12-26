import { describe, expect, it } from 'vitest';
import type { InspectReport } from '../types';
import { describeCamera, describeImage, describeLength, describeRaw, describeSize, infoCsv, infoText } from './file-info';

const REPORT: InspectReport = {
  format: 'jpeg', mimeType: 'image/jpeg', byteLength: 1000, width: 4032, height: 3024,
  hasExif: true, hasGps: true, hasXmp: false, hasIcc: false, hasComments: false, hasPrivacyRisk: true, metadataBytes: 500,
  cameraMake: 'Acme', cameraModel: 'Acme One', software: null, dateTime: '2026:12:25 14:03:22', dpi: 72, tagsFound: ['EXIF', 'Camera', 'DateTime', 'GPS'],
  shot: { exposure: [1, 250], aperture: [178, 100], iso: 64, focalLength: [686, 100], focalLength35mm: 24, lens: 'Main Camera', location: [-33_859_972, 151_211_111] },
};
const EMPTY = { exposure: null, aperture: null, iso: null, focalLength: null, focalLength35mm: null, lens: null, location: null };

describe('describeImage', () => {
  it('lists how and where a photo was taken', () => {
    const { rows, privacy, cleanup } = describeImage(REPORT);
    expect(Object.fromEntries(rows.map(({ label, value }) => [label, value]))).toEqual({
      格式: 'JPEG', 尺寸: '4032 × 3024（4:3）', 像素: '1219 萬', dpi: '72', '300 dpi 印出來': '34.1 × 25.6 公分',
      拍攝時間: '2026/12/25 14:03', 拍攝地點: '-33.859972, 151.211111', 相機: 'Acme One',
      鏡頭: 'Main Camera · 6.9 mm（等效 24 mm）', 曝光: '1/250 秒 · f/1.8 · ISO 64',
    });
    expect([privacy, cleanup]).toEqual(['相機、拍攝時間、拍攝地點', 'strip']);
  });

  it('leaves out what the file does not say', () => {
    const plain = { ...REPORT, format: 'png' as const, width: 100, height: 70, hasPrivacyRisk: false, cameraMake: null, cameraModel: null, dateTime: null, dpi: null, tagsFound: [], shot: EMPTY };
    expect(describeImage(plain)).toEqual({
      rows: [{ label: '格式', value: 'PNG' }, { label: '尺寸', value: '100 × 70' }, { label: '300 dpi 印出來', value: '0.8 × 0.6 公分' }], cleanup: 'strip',
    });
    expect(describeImage({ ...plain, format: 'svg', width: null, height: null }).rows).toEqual([{ label: '格式', value: 'SVG' }]);
  });

  it('counts the frames of an animation', () => {
    const { rows } = describeImage({ ...REPORT, format: 'gif', hasPrivacyRisk: false, cameraMake: null, cameraModel: null, dateTime: null, dpi: null, shot: EMPTY }, { gif: { width: 4032, height: 3024, frames: 24, durationMs: 1920 } });
    expect(rows.slice(2)).toEqual([{ label: '格數', value: '24 格' }, { label: '長度', value: '1.92 秒' }, { label: '每秒格數', value: '12.5' }]);
  });

  it('counts the pages of a scan', () => {
    const rows = (pages: number) => describeImage({ ...REPORT, format: 'tiff' }, { pages }).rows;
    expect(rows(3)).toContainEqual({ label: '頁數', value: '3 頁' });
    expect(rows(1).some(({ label }) => label === '頁數')).toBe(false);
  });

  it('writes slow shutters in seconds', () => {
    const slow = (exposure: [number, number]) => describeImage({ ...REPORT, shot: { ...EMPTY, exposure } }).rows.find(({ label }) => label === '曝光')?.value;
    expect([slow([1, 3]), slow([1, 4]), slow([30, 1]), slow([10, 80_000])]).toEqual(['0.3 秒', '1/4 秒', '30 秒', '1/8000 秒']);
  });
});

it('names common shapes, whichever way they are held', () => {
  expect([[1920, 1080], [1080, 1920], [1366, 768], [1000, 1000], [1170, 2532]].map(([w, h]) => describeSize(w!, h!)))
    .toEqual(['1920 × 1080（16:9）', '1080 × 1920（9:16）', '1366 × 768（16:9）', '1000 × 1000（1:1）', '1170 × 2532']);
});

it('writes lengths, carrying rounded seconds over', () => {
  expect([0.04, 5, 59.96, 83.4, 3723.9].map(describeLength)).toEqual(['0:00.0', '0:05.0', '1:00.0', '1:23.4', '1:02:03']);
});

it('does not repeat the brand', () => {
  expect([describeCamera('NIKON CORPORATION', 'NIKON D750'), describeCamera('Apple', 'iPhone 15'), describeCamera(null, 'X'), describeCamera(null, null)])
    .toEqual(['NIKON D750', 'Apple iPhone 15', 'X', '']);
});

it('puts files with different details in one table', () => {
  const files = [
    { name: 'a.jpg', rows: [{ label: '尺寸', value: '1 × 2' }, { label: '拍攝地點', value: '-33.8, 151.2' }] },
    { name: '=cmd.mp4', rows: [{ label: '尺寸', value: '3 × 4' }, { label: '標題', value: '他說 "好", -ok' }, { label: '專輯', value: '-1+2' }] },
  ];
  expect(infoCsv(files).split('\r\n')).toEqual([
    '"檔名","尺寸","拍攝地點","標題","專輯"',
    '"a.jpg","1 × 2","-33.8, 151.2","",""',
    '"\'=cmd.mp4","3 × 4","","他說 ""好"", -ok","\'-1+2"',
  ]);
  expect(infoText('a.jpg', files[0]!.rows)).toBe('a.jpg\n尺寸：1 × 2\n拍攝地點：-33.8, 151.2');
});

it('describes a RAW file by what the camera wrote next to the photo', () => {
  const shot = { ...REPORT.shot, location: null };
  const report = { ...REPORT, width: null, height: null, shot };
  const { rows, privacy, cleanup } = describeRaw('IMG_1.nef', report, { photo: { width: 1616, height: 1080 }, full: { width: 6048, height: 4024 }, place: [-33_859_972, 151_211_111] });
  expect(rows.map(({ label, value }) => `${label} ${value}`)).toEqual([
    '格式 相機 RAW（NEF）', '尺寸 大約 6048 × 4024', '裡面的照片 JPEG，1616 × 1080', '拍攝時間 2026/12/25 14:03', '拍攝地點 -33.859972, 151.211111',
    '相機 Acme One', '鏡頭 Main Camera · 6.9 mm（等效 24 mm）', '曝光 1/250 秒 · f/1.8 · ISO 64',
  ]);
  expect([privacy, cleanup]).toEqual(['拍攝地點、拍攝時間、相機，可能還有相機的序號', 'convert-raw']);

  const bare = describeRaw('a.crw', { ...report, dateTime: null, dpi: null, cameraMake: null, cameraModel: null, shot: EMPTY }, { photo: null, full: null, place: null });
  expect(bare).toEqual({ rows: [{ label: '格式', value: '相機 RAW（CRW）' }, { label: '裡面的照片', value: '沒有' }], privacy: '相機寫的紀錄，可能包括序號' });
});
