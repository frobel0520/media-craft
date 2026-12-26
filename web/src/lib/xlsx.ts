import type { CellValue } from './cell-value';
import { escapeXml, XML_HEAD, zipOffice } from './office-zip';
import { WIDE } from './pdf-text';

export interface Sheet {
  name: string;
  rows: CellValue[][];
  merges: ReadonlyArray<{ row: number; column: number; rows: number; columns: number }>;
}

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELATION = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
/** Excel 一格最多放這麼多字。 */
const CELL_LETTERS = 32767;

/** 第幾欄的代號：A、B……Z、AA。 */
export function columnName(index: number): string {
  let name = '';
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  return name;
}

/** 工作表名稱不能有這些符號，最長 31 個字，也不能重複。 */
export function sheetNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const base = name.replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31) || '表格';
    let unique = base;
    for (let count = 2; used.has(unique.toLowerCase()); count++) unique = `${base.slice(0, 31 - ` (${count})`.length)} (${count})`;
    used.add(unique.toLowerCase());
    return unique;
  });
}

/** 好幾個表格上下排在同一張工作表，中間空一列。 */
export function onOneSheet(sheets: readonly Sheet[]): Sheet {
  const all: Omit<Sheet, 'merges'> & { merges: Array<Sheet['merges'][number]> } = { name: '全部表格', rows: [], merges: [] };
  for (const { rows, merges } of sheets) {
    if (all.rows.length) all.rows.push([]);
    all.merges.push(...merges.map((merge) => ({ ...merge, row: merge.row + all.rows.length })));
    all.rows.push(...rows);
  }
  return all;
}

const widthOf = (text: string) => Math.max(...text.split('\n').map((line) => Array.from(line).reduce((sum, letter) => sum + (WIDE.test(letter) ? 2 : 1), 0)));

/** 做出 XLSX。文字直接寫在格子裡，開頭是等號也不會變成公式。 */
export async function buildXlsx(sheets: readonly Sheet[]): Promise<Blob> {
  const formats: string[] = [];
  const styles: string[] = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  const styleOf = (format: string | null, wrap: boolean, merged: boolean) => {
    if (format !== null && !formats.includes(format)) formats.push(format);
    const id = format === null ? 0 : 164 + formats.indexOf(format);
    const style = `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0"${id ? ' applyNumberFormat="1"' : ''} applyAlignment="1"><alignment vertical="center"${merged ? ' horizontal="center"' : ''}${wrap ? ' wrapText="1"' : ''}/></xf>`;
    if (!styles.includes(style)) styles.push(style);
    return styles.indexOf(style);
  };
  const names = sheetNames(sheets.map(({ name }) => name));
  const pages = sheets.map(({ rows, merges }) => {
    const columns = Math.max(1, ...rows.map((row) => row.length));
    const joined = new Set(merges.map(({ row, column }) => `${row},${column}`));
    const wide = new Set(merges.filter((merge) => merge.columns > 1).map(({ row, column }) => `${row},${column}`));
    const widths = Array.from({ length: columns }, () => 0);
    const body = rows.map((row, at) => `<row r="${at + 1}">${row.map((cell, column) => {
      if (cell === '') return '';
      const place = `${columnName(column)}${at + 1}`;
      const merged = joined.has(`${at},${column}`);
      if (typeof cell === 'object') {
        widths[column] = Math.max(widths[column]!, String(cell.value).length + cell.format.replace(/[^",/]/g, '').length + 2);
        return `<c r="${place}" s="${styleOf(cell.format, false, merged)}"><v>${cell.value}</v></c>`;
      }
      if (!wide.has(`${at},${column}`)) widths[column] = Math.max(widths[column]!, widthOf(cell));
      // 太長的字在 60 個字寬的欄位裡自動換行。
      return `<c r="${place}" s="${styleOf(null, cell.includes('\n') || widthOf(cell) > 60, merged)}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.slice(0, CELL_LETTERS))}</t></is></c>`;
    }).join('')}</row>`).join('');
    const areas = merges.map(({ row, column, rows: height, columns: width }) => `<mergeCell ref="${columnName(column)}${row + 1}:${columnName(column + width - 1)}${row + height}"/>`);
    return `${XML_HEAD}<worksheet xmlns="${MAIN}"><cols>${widths.map((width, column) => `<col min="${column + 1}" max="${column + 1}" width="${Math.min(60, Math.max(8, width)) + 2}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData>${areas.length ? `<mergeCells count="${areas.length}">${areas.join('')}</mergeCells>` : ''}</worksheet>`;
  });
  const each = (make: (number: number) => string) => sheets.map((_, index) => make(index + 1)).join('');
  return zipOffice([
    { name: '[Content_Types].xml', content: `${XML_HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${XLSX_TYPE}.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${each((number) => `<Override PartName="/xl/worksheets/sheet${number}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)}</Types>` },
    { name: '_rels/.rels', content: `${XML_HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELATION}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', content: `${XML_HEAD}<workbook xmlns="${MAIN}" xmlns:r="${RELATION}"><sheets>${each((number) => `<sheet name="${escapeXml(names[number - 1]!)}" sheetId="${number}" r:id="rId${number}"/>`)}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', content: `${XML_HEAD}<Relationships xmlns="${PACKAGE}/relationships">${each((number) => `<Relationship Id="rId${number}" Type="${RELATION}/worksheet" Target="worksheets/sheet${number}.xml"/>`)}<Relationship Id="rId${sheets.length + 1}" Type="${RELATION}/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', content: `${XML_HEAD}<styleSheet xmlns="${MAIN}">${formats.length ? `<numFmts count="${formats.length}">${formats.map((format, index) => `<numFmt numFmtId="${164 + index}" formatCode="${escapeXml(format)}"/>`).join('')}</numFmts>` : ''}<fonts count="1"><font><sz val="12"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${styles.length}">${styles.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` },
    ...pages.map((content, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, content })),
  ], XLSX_TYPE);
}
