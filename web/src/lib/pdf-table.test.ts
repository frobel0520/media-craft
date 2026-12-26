import { describe, expect, it } from 'vitest';
import type { Letter, Line, PageMarks } from './page-marks';
import { findTables, joinTables } from './pdf-table';
import { WIDE } from './pdf-text';

const SIZE = 10;
const widthOf = (text: string) => Array.from(text).reduce((sum, letter) => sum + (WIDE.test(letter) ? SIZE : SIZE / 2), 0);
/** 從 `x` 開始寫一段字；`align` 是 right 時，`x` 是右邊。 */
function write(text: string, x: number, y: number, align: 'left' | 'right' = 'left'): Letter[] {
  let at = align === 'right' ? x - widthOf(text) : x;
  return Array.from(text).map((letter, index) => {
    const width = widthOf(letter);
    at += width;
    return { text: letter, x: at - width, y, width, size: SIZE, angle: 0, starts: index === 0 };
  });
}
const across = (at: number, from: number, to: number): Line => ({ at, from, to });
const page = (letters: Letter[][], lines: Partial<PageMarks> = {}): PageMarks => ({ letters: letters.flat(), across: [], down: [], ...lines });
/** 每一列 20 點高；數字靠右，其他靠左。 */
const table = (rows: string[][], columns: Array<[x: number, align: 'left' | 'right']>, top = 100, step = 20) => rows.flatMap((row, at) => row.map((text, column) => write(text, ...[columns[column]![0], top + at * step] as const, columns[column]![1])));
const rowsOf = (marks: PageMarks) => findTables(marks, 0).map(({ rows }) => rows);

const BANK: Array<[number, 'left' | 'right']> = [[50, 'left'], [130, 'left'], [320, 'right'], [400, 'right']];
const statement = [['日期', '摘要', '支出', '餘額'], ['01/02', '轉帳支出', '1,200', '88,800'], ['01/03', '薪資入帳', '', '138,800'], ['01/05', 'ATM 提款', '3,000', '135,800'], ['01/09', '電費', '950', '134,850']];

describe('tables without lines', () => {
  it('reads columns from the space between them and keeps empty cells', () => {
    expect(rowsOf(page(table(statement, BANK)))).toEqual([statement]);
  });

  it('leaves out the title, the sentences around it and the page number', () => {
    const marks = page([
      write('帳戶交易明細', 200, 40), write('以下資料僅供參考，實際金額以本公司帳務系統為準，如有疑問請洽客服人員。', 50, 65),
      ...table(statement, BANK), write('本表由系統自動產生，請妥善保存，如有錯誤請在三十日內提出。', 50, 215), write('第 1 頁', 220, 260),
    ]);
    expect(rowsOf(marks)).toEqual([statement]);
  });

  it('joins the lines of a wrapped cell', () => {
    const rows = [['項目', '內容', '金額'], ['設計', '含手機版與桌機版，提供三款設計', '180,000'], ['', '稿供甲方選擇', ''], ['會員', 'First year', '320,000'], ['', 'updates', ''], ['後台', '訂單管理', '450,000']];
    const letters = rows.flatMap((row, index) => row.map((text, column) => write(text, [50, 120, 400][column]!, 100 + [0, 22, 36, 58, 72, 94][index]!, column === 2 ? 'right' : 'left')));
    expect(rowsOf(page(letters))).toEqual([[['項目', '內容', '金額'], ['設計', '含手機版與桌機版，提供三款設計稿供甲方選擇', '180,000'], ['會員', 'First year\nupdates', '320,000'], ['後台', '訂單管理', '450,000']]]);
  });

  it('keeps rows apart when they come in groups of five', () => {
    const rows = Array.from({ length: 15 }, (_, index) => [`A${index}`, '螺絲', String(100 + index)]);
    const letters = rows.flatMap((row, index) => row.map((text, column) => write(text, [50, 120, 260][column]!, 100 + index * 14 + Math.floor(index / 5) * 8)));
    expect(rowsOf(page(letters))).toEqual([rows]);
  });

  it('matches headings on the left with numbers on the right', () => {
    const rows = [['編號', '帳面數量合計', '實盤數量合計'], ['A1', '406', '409'], ['A2', '88', '86'], ['A3', '163', '161']];
    const letters = [write('編號', 50, 100), write('帳面數量合計', 90, 100), write('實盤數量合計', 170, 100), ...table(rows.slice(1), [[50, 'left'], [160, 'right'], [240, 'right']], 120)];
    expect(rowsOf(page(letters))).toEqual([rows]);
  });

  it('separates a cut-off cell that touches the next column', () => {
    const rows = [['品名', '規格', '數量'], ['螺帽', 'M4', '12'], ['Bearing 62', 'M3', '40'], ['墊片', 'M5', '7'], ['油封', 'M6', '9'], ['Bearing 63', 'M8', '5']];
    expect(rowsOf(page(table(rows, [[50, 'left'], [100, 'left'], [200, 'right']])))).toEqual([rows]);
  });

  it('reads reports printed in one typeface width with dashes as lines', () => {
    const lines = [
      'ITEM NO   DESCRIPTION               QTY ON HAND     AMOUNT',
      '--------  ------------------------  -----------  ---------',
      'P-00001   OIL SEAL 25X40                  2,072  14,750.64',
      'P-00002   LONG DESCRIPTION OF ITEM           -5     -11.42',
      'P-00003   BEARING 6204 ZZ                   404   3,094.72',
      'P-00004   LONG DESCRIPTION OF ITEM           12     120.00',
      '--------  ------------------------  -----------  ---------',
    ];
    // 整列是一個字串，空白也是一個字，而且和字一樣寬。
    const letters = lines.map((line, at) => Array.from(line).map((text, index): Letter => ({ text, x: 40 + index * 6, y: 100 + at * 12, width: 6, size: SIZE, angle: 0, starts: index === 0 })));
    expect(rowsOf(page(letters))).toEqual([[
      ['ITEM NO', 'DESCRIPTION', 'QTY ON HAND', 'AMOUNT'], ['P-00001', 'OIL SEAL 25X40', '2,072', '14,750.64'], ['P-00002', 'LONG DESCRIPTION OF ITEM', '-5', '-11.42'],
      ['P-00003', 'BEARING 6204 ZZ', '404', '3,094.72'], ['P-00004', 'LONG DESCRIPTION OF ITEM', '12', '120.00'],
    ]]);
  });

  it('does not take columns of an article, numbered lists or stacked vertical text for tables', () => {
    const line = '這一行文章寫得很滿剛好到邊界';
    const article = Array.from({ length: 8 }, (_, index) => [write(line, 50, 100 + index * 16), write(line, 230, 100 + index * 16)]).flat();
    const list = Array.from({ length: 6 }, (_, index) => [write(`${index + 1}.`, 50, 100 + index * 16), write(line, 75, 100 + index * 16)]).flat();
    const stacked = Array.from({ length: 6 }, (_, column) => Array.from(line.slice(0, 10), (letter, index) => write(letter, 300 - column * 25, 100 + index * 11)[0]!));
    expect([article, list, stacked].map((letters) => rowsOf(page(letters)))).toEqual([[], [], []]);
  });

  it('reads a page that is turned', () => {
    const turned = page(table(statement, BANK)).letters.map((letter): Letter => ({ ...letter, x: 800 - letter.y, y: letter.x, angle: 90 }));
    expect(rowsOf({ letters: turned, across: [], down: [] })).toEqual([statement]);
  });
});

describe('tables with lines', () => {
  const xs = [40, 120, 200, 280];
  const ys = [80, 105, 130, 155];
  const grid = { across: ys.map((y) => across(y, 40, 280)), down: xs.map((x) => across(x, 80, 155)) };
  const inGrid = (rows: string[][]) => table(rows, [[45, 'left'], [125, 'left'], [205, 'left']], 97, 25);

  it('puts text into the cells even when a column is empty', () => {
    const rows = [['姓名', '電話', '簽名'], ['王', '1234', ''], ['林', '5678', '']];
    expect(rowsOf(page(inGrid(rows), grid))).toEqual([rows]);
  });

  it('finds merged cells', () => {
    const rows = [['部門', '上半年', ''], ['', '第一季', '第二季'], ['業務', '1200', '1350']];
    const [found] = findTables(page(inGrid(rows), {
      across: [across(80, 40, 280), across(105, 120, 280), across(130, 40, 280), across(155, 40, 280)],
      down: [across(40, 80, 155), across(120, 80, 155), across(200, 105, 155), across(280, 80, 155)],
    }), 0);
    expect(found!.rows).toEqual(rows);
    expect(found!.merges).toEqual([{ row: 0, column: 0, rows: 2, columns: 1 }, { row: 0, column: 1, rows: 1, columns: 2 }]);
  });

  it('splits a frame that has only column lines into rows', () => {
    const rows = [['一月', '10', '20'], ['二月', '11', '21'], ['三月', '12', '22'], ['四月', '13', '23']];
    expect(rowsOf(page(table(rows, [[45, 'left'], [125, 'left'], [205, 'left']], 95, 16), { across: [across(80, 40, 280), across(155, 40, 280)], down: grid.down }))).toEqual([rows]);
  });

  it('includes the rows without a background when every other row is shaded', () => {
    const rows = [['一月', '10', '20'], ['二月', '11', '21'], ['三月', '12', '22'], ['四月', '13', '23']];
    const shaded = [80, 120].flatMap((top) => [top, top + 20]);
    const down = [80, 120].flatMap((top) => xs.map((x) => across(x, top, top + 20)));
    expect(rowsOf(page(table(rows, [[45, 'left'], [125, 'left'], [205, 'left']], 94), { across: shaded.map((y) => across(y, 40, 280)), down }))).toEqual([rows]);
  });

  it('does not get stuck on drawings with thousands of lines', () => {
    const lines = Array.from({ length: 20_000 }, (_, index) => across((index * 7) % 1500, (index * 13) % 2000, (index * 13) % 2000 + 30));
    const started = performance.now();
    expect(rowsOf(page([write('平面圖', 60, 100)], { across: lines, down: lines }))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('ignores a frame around ordinary text', () => {
    expect(rowsOf(page([write('注意事項', 60, 100), write('請妥善保管', 60, 120)], { across: [across(80, 40, 280), across(155, 40, 280)], down: [across(40, 80, 155), across(280, 80, 155)] }))).toEqual([]);
  });
});

describe('joinTables', () => {
  const pages = (second: string[][], columns = BANK) => joinTables([...findTables(page(table(statement, BANK)), 0), ...findTables(page(table(second, columns)), 1)]);

  it('continues on the next page and keeps the repeated heading once', () => {
    const more = [['01/11', '水費', '320', '134,530'], ['01/12', '退款', '', '135,000'], ['01/20', '停車費', '60', '134,940']];
    const [joined, ...others] = pages([statement[0]!, ...more]);
    expect(others).toEqual([]);
    expect(joined!.rows).toEqual([...statement, ...more]);
    expect([joined!.page, joined!.lastPage]).toEqual([0, 1]);
    expect(pages(more)[0]!.rows).toEqual([...statement, ...more]);
  });

  it('keeps a different table separate', () => {
    expect(pages([['編號', '姓名'], ['1', '王'], ['2', '林'], ['3', '陳']], [[50, 'left'], [300, 'left']])).toHaveLength(2);
  });

  it('repairs a row that is cut in two by the page break', () => {
    const [first] = findTables(page(table([['名稱', '說明'], ['主機', '一年份的雲端主機與維'], ['設計', '三款'], ['網域', '一年份的網域註冊費用']], [[50, 'left'], [150, 'left']])), 0);
    const [second] = findTables(page([write('加上管理', 150, 100), ...table([['備份', '每天'], ['監控', '全天'], ['客服', '平日']], [[50, 'left'], [150, 'left']], 120)]), 1);
    const [joined] = joinTables([first!, { ...second!, rows: [['', '加上管理'], ...second!.rows], heads: [[0, SIZE], ...second!.heads] }]);
    expect(joined!.rows.slice(3, 5)).toEqual([['網域', '一年份的網域註冊費用加上管理'], ['備份', '每天']]);
  });
});
