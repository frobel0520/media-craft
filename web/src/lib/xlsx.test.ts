import { inflateRawSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { updateCrc } from './zip-blob';
import { buildXlsx, columnName, onOneSheet, sheetNames, XLSX_TYPE } from './xlsx';

/** 照 ZIP 的目錄逐一解開，順便核對檢查碼與大小。 */
async function unzip(blob: Blob): Promise<Record<string, string>> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const files: Record<string, string> = {};
  let at = view.getUint32(end + 16, true);
  for (let index = 0; index < view.getUint16(end + 10, true); index++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const [checksum, packed, size, nameLength, offset] = [view.getUint32(at + 16, true), view.getUint32(at + 20, true), view.getUint32(at + 24, true), view.getUint16(at + 28, true), view.getUint32(at + 42, true)];
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const start = offset + 30 + nameLength;
    expect(new TextDecoder().decode(bytes.subarray(offset + 30, start))).toBe(name);
    const content = new Uint8Array(inflateRawSync(bytes.subarray(start, start + packed)));
    expect([content.length, (updateCrc(0xffffffff, content) ^ 0xffffffff) >>> 0]).toEqual([size, checksum]);
    files[name] = new TextDecoder().decode(content);
    at += 46 + nameLength;
  }
  return files;
}

it('writes text, numbers and merged cells', async () => {
  const blob = await buildXlsx([{ name: '表格 1', rows: [['部門 <A&B>', ''], ['=1+1', { value: 1234.5, format: '#,##0.00' }], ['a\nb', { value: -2, format: '"NT$"0' }]], merges: [{ row: 0, column: 0, rows: 1, columns: 2 }] }]);
  expect(blob.type).toBe(XLSX_TYPE);
  const files = await unzip(blob);
  expect(Object.keys(files)).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']);
  const sheet = files['xl/worksheets/sheet1.xml']!;
  expect(sheet).toContain('t="inlineStr"><is><t xml:space="preserve">部門 &lt;A&amp;B&gt;</t></is></c></row>');
  // 等號開頭的是文字，不是公式。
  expect(sheet).toContain('<is><t xml:space="preserve">=1+1</t></is>');
  expect(sheet).not.toContain('<f>');
  expect(sheet).toMatch(/<c r="B2" s="\d+"><v>1234\.5<\/v><\/c>/);
  expect(sheet).toContain('<mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>');
  expect(files['xl/styles.xml']).toContain('<numFmt numFmtId="165" formatCode="&quot;NT$&quot;0"/>');
  expect(files['xl/styles.xml']).toContain('wrapText="1"');
});

it('gives every table its own sheet, or puts them on one with a gap', async () => {
  const sheets = [{ name: '表格 1', rows: [['a']], merges: [] }, { name: '表格 2', rows: [['b', ''], ['c', 'd']], merges: [{ row: 0, column: 0, rows: 1, columns: 2 }] }];
  const files = await unzip(await buildXlsx(sheets));
  expect(files['xl/workbook.xml']).toContain('<sheet name="表格 1" sheetId="1" r:id="rId1"/><sheet name="表格 2" sheetId="2" r:id="rId2"/>');
  expect(files['xl/worksheets/sheet2.xml']).toContain('>d<');
  expect(onOneSheet(sheets)).toEqual({ name: '全部表格', rows: [['a'], [], ['b', ''], ['c', 'd']], merges: [{ row: 2, column: 0, rows: 1, columns: 2 }] });
});

it('names columns and sheets the way Excel accepts', () => {
  expect([0, 25, 26, 51, 52, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA']);
  expect(sheetNames(['a/b:c', 'A B C', '', "'x'", 'y'.repeat(40), 'y'.repeat(40)])).toEqual(['a b c', 'A B C (2)', '表格', 'x', 'y'.repeat(31), `${'y'.repeat(27)} (2)`]);
});

it('drops characters that XML does not allow', async () => {
  const files = await unzip(await buildXlsx([{ name: 'a', rows: [['x\u0001\ud800y😀']], merges: [] }]));
  expect(files['xl/worksheets/sheet1.xml']).toContain('>xy😀<');
});
