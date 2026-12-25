import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream, PDFString, rgb } from 'pdf-lib';
import { deflateSync, crc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { visibleArea } from './pdf-page-box';
import { placeOnPage, stampPdf } from './pdf-stamp';

/** 一個像素的 PNG。 */
function tinyPng(): ArrayBuffer {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4);
    const check = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, check]);
  };
  const header = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const file = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, 10, 20, 30, 128]))), chunk('IEND', Buffer.alloc(0)),
  ]);
  return new Uint8Array(file).buffer;
}
const toFile = async (document: PDFDocument) => new File([new Uint8Array(await document.save())], 'contract.pdf');
const paper = { x: 0, y: 0, width: 600, height: 800 };

describe('placeOnPage', () => {
  /** 中心點在畫面左上角往右 150、往下 180。 */
  const stamp = { x: 150, y: 180, width: 180, height: 40 };

  it('measures from the top left of the page as it is shown', () => {
    expect(placeOnPage(stamp, paper, 0)).toMatchObject({ x: 60, y: 600, width: 180, height: 40, angle: 0 });
  });

  it('leans around the middle, whichever way the page is turned', () => {
    for (const rotation of [0, 90, 180, 270]) {
      const { x, y, width, height, cos, sin } = placeOnPage(stamp, paper, rotation, 30);
      const straight = placeOnPage(stamp, paper, rotation);
      const middle = (p: typeof straight) => [p.x + (p.width * p.cos - p.height * p.sin) / 2, p.y + (p.width * p.sin + p.height * p.cos) / 2];
      const [a, b] = middle({ x, y, width, height, cos, sin, angle: 0 });
      expect(a).toBeCloseTo(middle(straight)[0]);
      expect(b).toBeCloseTo(middle(straight)[1]);
    }
  });

  it.each([90, 180, 270])('finds the same spot on a page turned %d degrees', (rotation) => {
    const { x, y, width, height, angle } = placeOnPage(stamp, paper, rotation);
    const [cos, sin] = [Math.round(Math.cos((angle * Math.PI) / 180)), Math.round(Math.sin((angle * Math.PI) / 180))];
    // 圖片四個角在紙上的位置，再照閱讀器的方式轉回畫面。
    const corners = [[0, 0], [width, 0], [0, height], [width, height]].map(([a, b]) => ({ x: x + a * cos - b * sin, y: y + a * sin + b * cos }));
    const shown = corners.map((point) => ({
      90: { x: point.y, y: point.x },
      180: { x: 600 - point.x, y: point.y },
      270: { x: 800 - point.y, y: 600 - point.x },
    })[rotation]!);
    // 左下、右下、左上、右上：順序沒變，表示圖片沒有顛倒。
    const wanted = [[60, 200], [240, 200], [60, 160], [240, 160]];
    shown.forEach((point, index) => {
      expect(point.x).toBeCloseTo(wanted[index][0]);
      expect(point.y).toBeCloseTo(wanted[index][1]);
    });
  });

  it('understands unusual rotation values the way viewers do', () => {
    expect(placeOnPage(stamp, paper, -90)).toEqual(placeOnPage(stamp, paper, 270));
    expect(placeOnPage(stamp, paper, 450)).toEqual(placeOnPage(stamp, paper, 90));
    expect(placeOnPage(stamp, paper, 45)).toEqual(placeOnPage(stamp, paper, 0));
  });
});

it('uses only the part of the page that viewers show', () => {
  expect(visibleArea({ x: 50, y: 60, width: 900, height: 300 }, paper)).toEqual({ x: 50, y: 60, width: 550, height: 300 });
  expect(visibleArea({ x: 500, y: 700, width: -400, height: -600 }, paper)).toEqual({ x: 100, y: 100, width: 400, height: 600 });
  expect(visibleArea({ x: 700, y: 0, width: 50, height: 50 }, paper)).toEqual(paper);
});

describe('stampPdf', () => {
  async function contract() {
    const document = await PDFDocument.create();
    document.setTitle('Contract');
    const [first, second] = [document.addPage([600, 800]), document.addPage([600, 800])];
    first.drawText('Terms');
    second.setRotation(degrees(90));
    document.getForm().createTextField('name').addToPage(first, { x: 10, y: 10 });
    const link = document.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9], A: { S: 'URI', URI: PDFString.of('https://example.com') } });
    second.node.set(PDFName.of('Annots'), document.context.obj([document.context.register(link)]));
    return toFile(document);
  }
  const images = ({ node }: ReturnType<PDFDocument['getPage']>) => node.Resources()!.lookup(PDFName.of('XObject'), PDFDict).keys().length;

  it('draws each picture once per stamp and keeps everything else', async () => {
    const stamps = [0.1, 0.5].map((x) => ({ page: 1, image: 0, x, y: 0.2, width: 0.3, height: 0.1 }));
    const file = await contract();
    const { buffer, pageCount } = await stampPdf(file, [tinyPng()], stamps);
    const output = await PDFDocument.load(buffer);
    expect(pageCount).toBe(2);
    expect(output.getTitle()).toBe('Contract');
    expect(output.getForm().getFields().map((field) => field.getName())).toEqual(['name']);
    const [first, second] = output.getPages();
    expect(second.node.Annots()!.size()).toBe(1);
    expect(images(second)).toBe(2);
    // 兩個簽名用同一張圖，檔案不會變大兩倍。
    const xobjects = second.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    expect(new Set(xobjects.values()).size).toBe(1);
    // 沒有簽名的頁面不動。
    const before = (await PDFDocument.load(await file.arrayBuffer())).getPage(0);
    expect(first.node.toString()).toBe(before.node.toString());
  });

  it('is not thrown off by what the page has already drawn', async () => {
    const document = await PDFDocument.create();
    const page = document.addPage([600, 800]);
    page.node.set(PDFName.of('Contents'), document.context.register(document.context.stream('0.5 0 0 -0.5 0 700 cm')));
    const { buffer } = await stampPdf(await toFile(document), [tinyPng()], [{ page: 0, image: 0, x: 0, y: 0, width: 0.5, height: 0.5 }]);
    const output = (await PDFDocument.load(buffer)).getPage(0);
    const contents = output.node.Contents() as PDFArray;
    const text = contents.asArray().map((_, index) => {
      const stream = contents.lookup(index);
      return stream instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(stream).decode()).toString().trim() : '';
    });
    // 原本的內容前後各有一個 q 與 Q，座標變換才不會影響後面畫的圖。
    const at = text.indexOf('0.5 0 0 -0.5 0 700 cm');
    expect([text[at - 1], text[at + 1]]).toEqual(['q', 'Q']);
  });

  describe('on top of form fields', () => {
    async function form(turn = 0) {
      const document = await PDFDocument.create();
      const page = document.addPage([600, 800]);
      page.setRotation(degrees(turn));
      const fields = document.getForm();
      for (const [index, name] of ['person.name', 'person.city', 'note'].entries()) {
        const field = fields.createTextField(name);
        field.setText(name);
        field.addToPage(page, { x: 60, y: 600 - index * 100, width: 200, height: 40, backgroundColor: rgb(0.8, 0.9, 1) });
      }
      const box = fields.createCheckBox('agree');
      box.check();
      box.addToPage(page, { x: 60, y: 100, width: 20, height: 20 });
      fields.acroForm.dict.set(PDFName.of('XFA'), PDFString.of('<xdp/>'));
      return document;
    }
    const names = (document: PDFDocument) => document.getForm().getFields().map((field) => field.getName());
    const operators = (document: PDFDocument) => {
      const contents = document.getPage(0).node.Contents() as PDFArray;
      return contents.asArray().map((_, index) => Buffer.from(decodePDFRawStream(contents.lookup(index) as PDFRawStream).decode()).toString()).join('\n');
    };
    /** 蓋在紙張上的 (x, y)；從下往上算。 */
    const stamp = (x: number, y: number, width: number, height: number) => ({
      page: 0, image: 0, x: x / 600, y: (800 - y - height) / 800, width: width / 600, height: height / 800,
    });

    it('turns the covered field into plain content below the new picture', async () => {
      const { buffer } = await stampPdf(await toFile(await form()), [tinyPng()], [stamp(70, 610, 60, 20), stamp(60, 100, 20, 20)]);
      const output = await PDFDocument.load(buffer);
      expect(names(output)).toEqual(['person.city', 'note']);
      expect(output.getPage(0).node.Annots()!.size()).toBe(2);
      expect(output.catalog.lookup(PDFName.of('AcroForm'), PDFDict).has(PDFName.of('XFA'))).toBe(false);
      const drawn = [...operators(output).matchAll(/\/(\w+)-\d+ Do/g)].map(([, kind]) => kind);
      expect(drawn).toEqual(['Field', 'Field', 'Mark', 'Mark']);
      // 外觀畫在欄位原本的位置；外框寬 1 點，所以往外半點。
      expect(operators(output)).toContain('1 0 0 1 59.5 599.5 cm');
    });

    it('leaves fields alone that are only touched at the edge', async () => {
      const { buffer } = await stampPdf(await toFile(await form()), [tinyPng()], [stamp(60, 636, 200, 40)]);
      expect(names(await PDFDocument.load(buffer))).toHaveLength(4);
    });

    it('finds the field on a turned page', async () => {
      // 紙張順時針轉 90 度後，紙上的 (x, y) 顯示在距左 y、距上 x 的地方。
      const { buffer } = await stampPdf(await toFile(await form(90)), [tinyPng()], [{ page: 0, image: 0, x: 500 / 800, y: 70 / 600, width: 40 / 800, height: 180 / 600 }]);
      expect(names(await PDFDocument.load(buffer))).toEqual(['person.name', 'note', 'agree']);
    });

    it('never shows a hidden field', async () => {
      const document = await form();
      const [widget] = document.getForm().getTextField('note').acroField.getWidgets();
      widget.setFlags(2);
      const { buffer } = await stampPdf(await toFile(document), [tinyPng()], [stamp(60, 400, 200, 40)]);
      const output = await PDFDocument.load(buffer);
      expect(names(output)).toHaveLength(4);
      expect(operators(output)).not.toContain('/Field');
    });
  });

  it('names the file that cannot be read', async () => {
    await expect(stampPdf(new File(['nope'], 'bad.pdf'), [], [])).rejects.toThrow('bad.pdf：無法讀取 PDF');
  });
});
