import { expect, it } from 'vitest';
import { makeBarcode } from './barcode';
import { barcodeSize, barcodeSvg, setPngDpi } from './barcode-image';
import { PNG_SIGNATURE, pngChunk } from './png';

const look = { showText: true, transparent: false, scale: 8 };

it('prints near the standard size', () => {
  // EAN-13 含留白 113 格。
  const size = barcodeSize(makeBarcode('4006381333931', 'ean13'), look);
  expect(size.width).toBe(113 * 8);
  expect(size.widthCm).toBeCloseTo(3.83, 2);
  expect(barcodeSize(makeBarcode('4006381333931', 'ean13'), { ...look, showText: false }).height).toBeLessThan(size.height);
});

it('makes an SVG with real sizes, readable text and no unsafe characters', async () => {
  const file = barcodeSvg(makeBarcode('A&<B', 'code128'), look);
  const text = await file.text();
  expect(file.name).toBe('barcode-A_B.svg');
  expect(text).toMatch(/^<svg [^>]*width="[\d.]+mm" height="[\d.]+mm"/);
  expect(text).toContain('&amp;</text>');
  expect(text).toContain('&lt;</text>');
  expect(await barcodeSvg(makeBarcode('/ABC+123', 'carrier'), { ...look, transparent: true, showText: false }).text()).not.toMatch(/fff|<text/);
});

it('writes the print resolution right after the header', () => {
  const header = pngChunk('IHDR', new Uint8Array(13));
  const png = Uint8Array.from([...PNG_SIGNATURE, ...header, ...pngChunk('IEND', [])]);
  const out = setPngDpi(png, 600);
  const view = new DataView(out.buffer);
  expect(new TextDecoder().decode(out.subarray(37, 41))).toBe('pHYs');
  expect([view.getUint32(41), view.getUint32(45), out[49]]).toEqual([23622, 23622, 1]);
  expect(out.length).toBe(png.length + 21);
});
