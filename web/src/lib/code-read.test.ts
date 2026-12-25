import { describe, expect, it, vi } from 'vitest';
import { makeBarcode, type BarcodeKind } from './barcode';
import { readCodes, type FoundCode } from './code-read';
import type { GrayImage, Point } from './gray-image';
import { makeQrCode } from './qr-code';

// 同時跑全部測試時，每張要好幾秒。
vi.setConfig({ testTimeout: 30_000 });

type Paper = { width: number; height: number; isDark: (x: number, y: number) => boolean };
type Place = { at: Point; angle?: number; unit: number; /** 右邊比左邊遠多少。 */ away?: number };

const qrPaper = (text: string): Paper => {
  const qr = makeQrCode(text);
  return { width: qr.size + 8, height: qr.size + 8, isDark: (x, y) => x >= 4 && y >= 4 && x < qr.size + 4 && y < qr.size + 4 && qr.isDark(Math.floor(x) - 4, Math.floor(y) - 4) };
};
const barPaper = (text: string, kind: BarcodeKind): Paper => {
  const { width, bars } = makeBarcode(text, kind);
  return { width: width + 20, height: 30, isDark: (x) => bars.some((bar) => x - 10 >= bar.x && x - 10 < bar.x + bar.width) };
};

/** 把紙張畫到照片上，邊緣依涵蓋的比例混色。 */
function draw(papers: Array<[Paper, Place]>, { width = 600, height = 480, light = 225, dark = 40, noise = 0 } = {}): GrayImage {
  const data = new Uint8Array(width * height).fill(150);
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (const [paper, { at, angle = 0, unit, away = 0 }] of papers) {
    const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
    const reach = (Math.hypot(paper.width, paper.height) / 2) * unit * (1 + away);
    for (let y = Math.max(0, Math.floor(at.y - reach)); y < Math.min(height, at.y + reach); y++) {
      for (let x = Math.max(0, Math.floor(at.x - reach)); x < Math.min(width, at.x + reach); x++) {
        let [covered, total] = [0, 0];
        for (const [stepX, stepY] of [[0.17, 0.33], [0.5, 0.17], [0.83, 0.33], [0.17, 0.67], [0.5, 0.83], [0.83, 0.67]] as const) {
          const [dx, dy] = [(x + stepX - at.x) / unit, (y + stepY - at.y) / unit];
          const [turnedX, turnedY] = [dx * cos + dy * sin, dy * cos - dx * sin];
          const depth = 1 / (1 - (turnedX * away) / paper.width);
          const [onX, onY] = [turnedX * depth + paper.width / 2, turnedY * depth + paper.height / 2];
          if (onX < 0 || onY < 0 || onX >= paper.width || onY >= paper.height) continue;
          covered++;
          total += paper.isDark(onX, onY) ? dark : light;
        }
        if (covered) data[y * width + x] = (total + (6 - covered) * 150) / 6;
      }
    }
  }
  if (noise) for (let at = 0; at < data.length; at++) data[at] = Math.max(0, Math.min(255, data[at]! + (random() + random() + random() - 1.5) * noise));
  return { data, width, height };
}

const read = (image: GrayImage) => readCodes(image).map(({ kind, text }) => `${kind} ${text}`);
const middle = ({ corners: [a, , c] }: FoundCode) => [Math.round((a.x + c.x) / 2), Math.round((a.y + c.y) / 2)];

describe('QR Code', () => {
  it.each([
    ['upright', { at: { x: 260, y: 220 }, unit: 6 }],
    ['turned', { at: { x: 300, y: 240 }, unit: 7, angle: 33 }],
    ['upside down', { at: { x: 300, y: 240 }, unit: 5, angle: 180 }],
    ['seen from the side', { at: { x: 300, y: 240 }, unit: 9, angle: 12, away: 0.45 }],
    ['small', { at: { x: 200, y: 200 }, unit: 2.4 }],
  ] satisfies Array<[string, Place]>)('reads one that is %s', (_, place) => {
    expect(read(draw([[qrPaper('https://example.com/菜單?table=12'), place]]))).toEqual(['qr https://example.com/菜單?table=12']);
  });

  it('reads a large one, a noisy one, and white on black', () => {
    const long = 'media-craft '.repeat(30);
    expect(read(draw([[qrPaper(long), { at: { x: 300, y: 240 }, unit: 5, angle: -8 }]]))).toEqual([`qr ${long}`]);
    expect(read(draw([[qrPaper('noise'), { at: { x: 300, y: 240 }, unit: 9, angle: 20 }]], { noise: 90 }))).toEqual(['qr noise']);
    expect(read(draw([[qrPaper('dark'), { at: { x: 300, y: 240 }, unit: 8 }]], { light: 30, dark: 220 }))).toEqual(['qr dark']);
  });
});

describe('barcodes', () => {
  it.each([
    ['ean13', '4710088412348', 0], ['ean13', '4710088412348', 180], ['upca', '036000291452', 90], ['ean8', '96385074', 25], ['code128', 'AB-1234567890', -40], ['code39', 'BOX-2026.7', 5],
  ] satisfies Array<[BarcodeKind, string, number]>)('reads %s %s turned by %d degrees', (kind, text, angle) => {
    expect(read(draw([[barPaper(text, kind), { at: { x: 300, y: 240 }, unit: 3, angle }]]))).toEqual([`${kind} ${text}`]);
  });

  it('reads the carrier barcode as Code 39', () => {
    expect(read(draw([[barPaper('/ABC+123', 'carrier'), { at: { x: 300, y: 240 }, unit: 3 }]]))).toEqual(['code39 /ABC+123']);
  });
});

it('finds every code in one picture, from top to bottom, and says where', () => {
  const codes = readCodes(draw([
    [qrPaper('second'), { at: { x: 150, y: 350 }, unit: 5 }], [barPaper('4710088412348', 'ean13'), { at: { x: 300, y: 90 }, unit: 3 }], [qrPaper('third'), { at: { x: 450, y: 350 }, unit: 5 }],
  ]));
  expect(codes.map(({ text }) => text)).toEqual(['4710088412348', 'second', 'third']);
  const [x, y] = middle(codes[1]!) as [number, number];
  expect(Math.hypot(x - 150, y - 350)).toBeLessThan(6);
  const [across] = middle(codes[0]!) as [number, number];
  expect(Math.abs(across - 300)).toBeLessThan(8);
});

it('keeps two codes with the same content', () => {
  const same = qrPaper('same');
  expect(readCodes(draw([[same, { at: { x: 200, y: 300 }, unit: 6 }], [same, { at: { x: 440, y: 300 }, unit: 6 }]]))).toHaveLength(2);
});

it('finds nothing in stripes, checks and noise', () => {
  const pattern = (value: (x: number, y: number) => number): GrayImage => ({ data: Uint8Array.from({ length: 360 * 240 }, (_, at) => value(at % 360, Math.floor(at / 360))), width: 360, height: 240 });
  expect(readCodes(pattern((x) => (Math.floor(x / 4) % 2) * 255))).toEqual([]);
  expect(readCodes(pattern((x, y) => ((Math.floor(x / 6) + Math.floor(y / 6)) % 2) * 255))).toEqual([]);
  expect(readCodes(pattern((x, y) => (Math.imul(x * 7919 + y * 104729, 2654435761) >>> 24)))).toEqual([]);
  expect(readCodes(pattern(() => 200))).toEqual([]);
});
