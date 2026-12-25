import { degrees, PDFDocument } from 'pdf-lib';
import { expect, it } from 'vitest';
import { cropPdf } from './pdf-crop';

/** 左邊裁 10%、上面裁 20%、右邊裁 30%、下面裁 40%，以畫面上看到的方向為準。 */
const BOX = { x: 0.1, y: 0.2, width: 0.6, height: 0.4 };

it.each([
  [0, { x: 120, y: 660, width: 120, height: 160 }],
  // 順時針轉 90 度顯示：畫面的左邊是紙的下緣，畫面的上面是紙的左邊。
  [90, { x: 140, y: 540, width: 80, height: 240 }],
  [180, { x: 160, y: 580, width: 120, height: 160 }],
  [270, { x: 180, y: 620, width: 80, height: 240 }],
])('cuts what is seen when the page is turned by %d degrees', async (angle, expected) => {
  const document = await PDFDocument.create();
  for (let page = 0; page < 2; page++) {
    const added = document.addPage([200, 400]);
    added.setMediaBox(100, 500, 200, 400);
    added.setRotation(degrees(angle));
  }
  const { buffer, pageCount } = await cropPdf(new File([new Uint8Array(await document.save())], 'a.pdf'), [BOX, null]);
  const [first, second] = (await PDFDocument.load(buffer)).getPages();
  expect(pageCount).toBe(2);
  const crop = first.getCropBox();
  for (const key of ['x', 'y', 'width', 'height'] as const) expect(crop[key]).toBeCloseTo(expected[key]);
  expect(first.getMediaBox()).toEqual({ x: 100, y: 500, width: 200, height: 400 });
  expect(second.getCropBox()).toEqual(second.getMediaBox());
});

it('cuts further inside a page that was cropped before', async () => {
  const document = await PDFDocument.create();
  document.addPage([200, 400]).setCropBox(50, 100, 100, 200);
  const { buffer } = await cropPdf(new File([new Uint8Array(await document.save())], 'a.pdf'), [BOX]);
  const { x, y, width, height } = (await PDFDocument.load(buffer)).getPage(0).getCropBox();
  expect([x, y, width, height].map(Math.round)).toEqual([60, 180, 60, 80]);
});
