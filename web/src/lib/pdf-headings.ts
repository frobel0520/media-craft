import { most, textOf, type Block, type Paragraph, type PdfDocument } from './pdf-blocks';
import { joinLines } from './pdf-text';

/** 找到的標題；`top` 是離頁面上緣多遠，單位是點。 */
export interface Heading { title: string; level: number; page: number; top: number }

const LONGEST = 80;
/** 目錄裡的一行，不是標題本身。 */
const LEADER = /(?:[.·…‧﹒]\s?){4,}/;
/** 網址與信箱不是標題。 */
const ADDRESS = /https?:|www\.|\S@\S+\.\S/i;
const NUMERAL = '[一二三四五六七八九十百零〇○0-9０-９]+';
const CHAPTER = new RegExp(`^(?:第\\s*${NUMERAL}\\s*[章篇編卷部回單](?:元)?(?=\\s|[：:、]|\\S{0,30}$)|(?:chapter|part|appendix)\\s+[\\dA-Z]+\\b)`, 'i');
const SECTION = new RegExp(`^(?:第\\s*${NUMERAL}\\s*[節講課]|section\\s+\\d+\\b|[（(]${NUMERAL}[)）])`, 'i');
const COUNTED = new RegExp(`^(?:${NUMERAL}[、.．]|[壹貳參肆伍陸柒捌玖拾]+[、.．]|\\d+\\s)`);
const DECIMAL = /^(?:\d+|[A-Z])((?:[.．]\d+)+)/;

/** 標題開頭的編號說它在第幾層；沒有編號時和最上層一樣。 */
export function depthOf(title: string): { depth: number; numbered: boolean } {
  const decimal = DECIMAL.exec(title);
  if (decimal) return { depth: decimal[1]!.split(/[.．]/).length, numbered: true };
  if (CHAPTER.test(title)) return { depth: 1, numbered: true };
  if (SECTION.test(title)) return { depth: 2, numbered: true };
  return { depth: 1, numbered: COUNTED.test(title) };
}

const paragraphsOf = (blocks: readonly Block[]): Paragraph[] => blocks.flatMap((block) => (block.kind === 'text' ? [block]
  : block.kind === 'columns' ? block.cells.flatMap((cell) => paragraphsOf(cell.blocks)) : []));

type Found = Heading & { size: number; bold: boolean; depth: number; numbered: boolean };

/** 太長而換行的標題接成一個；下一行有自己的編號就是另一個。 */
function joinWrapped(found: readonly Found[]): Found[] {
  const joined: Array<Found & { bottom: number }> = [];
  for (const each of found) {
    const last = joined.at(-1);
    const step = last?.page === each.page ? each.top - last.bottom : Infinity;
    if (last && !each.numbered && last.bold === each.bold && Math.abs(last.size - each.size) < 0.6 && step > 0 && step < each.size * 1.7 && last.title.length + each.title.length < LONGEST * 2) {
      last.title = joinLines(last.title, each.title);
      last.bottom = each.top;
    } else joined.push({ ...each, bottom: each.top });
  }
  return joined;
}

/** 文件裡的標題：字比內文大，或是單獨一行的粗體、章節編號。層級照字的大小、粗細與編號排。 */
export function findHeadings({ sections, body }: PdfDocument): Heading[] {
  const found = joinWrapped(paragraphsOf(sections.flatMap(({ blocks }) => blocks)).flatMap((paragraph): Found[] => {
    const { runs, at, level, bullet, stops } = paragraph;
    const title = textOf(runs).replace(/\s+/g, ' ').trim();
    if (!at || bullet || !/\p{L}/u.test(title) || title.length > LONGEST || LEADER.test(title) || ADDRESS.test(title) || stops.some(({ dots }) => dots)) return [];
    const { depth, numbered } = depthOf(title);
    const inked = runs.filter(({ text }) => text.trim());
    const bold = inked.every(({ look }) => look.bold);
    const { size } = inked[0]!.look;
    // 和內文一樣大的字，要是粗體或寫著第幾章才算，而且不能是一句話。
    const isLine = !/[。，；,;:：]$/.test(title) && size > body.size * 0.95;
    if (!level && !(isLine && ((bold && !body.bold) || (numbered && CHAPTER.test(title) && title.length <= 40)))) return [];
    return [{ title, level: 0, page: at.page, top: at.top, size, bold, depth, numbered }];
  })).filter(({ title, numbered }) => numbered || !/[。.；;]$/.test(title));
  if (!found.length) return [];
  // 差不到一點的當作一樣大。
  const sizes = [...new Set(found.map(({ size }) => size))].sort((a, b) => b - a);
  const steps = new Map<number, number>();
  sizes.forEach((size, index) => steps.set(size, index && sizes[index - 1]! - size <= Math.max(0.9, size * 0.06) ? steps.get(sizes[index - 1]!)! : index));
  const lookOf = ({ size, bold, depth }: Found) => steps.get(size)! * 100 + (bold ? 0 : 50) + depth;
  const looks = [...new Set(found.map(lookOf))].sort((a, b) => a - b);
  // 編號一樣深的放在同一層，即使有幾個的字大小不同。
  const byDepth = new Map<number, number>();
  for (const depth of [...new Set(found.flatMap((each) => (each.numbered ? [each.depth] : [])))].sort((a, b) => a - b)) {
    const usual = most(found.filter((each) => each.numbered && each.depth === depth), (each) => looks.indexOf(lookOf(each)))!;
    byDepth.set(depth, Math.max(usual, Math.max(-1, ...byDepth.values()) + 1));
  }
  const rankOf = (each: Found) => (each.numbered ? byDepth.get(each.depth)! : looks.indexOf(lookOf(each)));
  const ranks = [...new Set(found.map(rankOf))].sort((a, b) => a - b);
  // 封面上最大的字是文件名稱，不是第一章，其他標題不用放在它下面。
  const isCover = ranks.length > 1 && found[0]!.page === 0 && !found[0]!.numbered && found.filter((each) => rankOf(each) === ranks[0]).length === 1 && rankOf(found[0]!) === ranks[0];
  let last = -1;
  return found.map((each, index) => {
    const isName = isCover && index === 0;
    const level = isName ? 0 : Math.min(ranks.indexOf(rankOf(each)) - (isCover ? 1 : 0), last + 1);
    last = isName ? -1 : level;
    return { title: each.title, page: each.page, top: each.top, level };
  });
}
