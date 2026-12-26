import type { Size } from './crop-box';
import { escapeXml, XML_HEAD, zipOffice } from './office-zip';
import { PAPER_MAX, type Align, type Block, type Cell, type ColumnsBlock, type Paragraph, type PdfDocument, type Picture, type PictureBlock, type Rule, type Section, type TableBlock, type TextRun } from './pdf-blocks';
import type { FontKind, TextLook } from './pdf-looks';

export const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
/** 放進文件裡的圖片；`blob` 是 PNG 或 JPEG。 */
export interface DocxPicture extends Picture { blob: Blob }
/** 寫內容時要登記的東西：連結、項目符號與圖片的編號。 */
interface Context { base: TextLook; links: Links | null; bullets: string[]; pictures: ReadonlyMap<Picture['figure'], number>; room: Size }

const MAIN = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const RELATION = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006';

/** Word 內建或 Windows、Mac 都找得到替代的字型。 */
const FONTS: Record<FontKind, { latin: string; wide: string }> = {
  sans: { latin: 'Arial', wide: '微軟正黑體' }, serif: { latin: 'Times New Roman', wide: '新細明體' }, mono: { latin: 'Courier New', wide: '細明體' }, kai: { latin: 'Times New Roman', wide: '標楷體' },
};
const ALIGN: Record<Align, string> = { left: 'left', center: 'center', right: 'right', both: 'both' };
/** 點換成二十分之一點；Word 的距離都用這個單位。 */
const twips = (points: number) => Math.round(points * 20);
const EMU = 12700;
/** 放不進最大的紙時縮小多少。 */
const fitOf = (width: number, height: number) => Math.min(1, PAPER_MAX / width, PAPER_MAX / height);
const hex = (color: string) => color.slice(1).toUpperCase();

/** 和預設不一樣的才寫，之後在 Word 裡改樣式才有作用。 */
function lookXml(look: TextLook, base: TextLook): string {
  const font = look.font === base.font ? '' : `<w:rFonts w:ascii="${FONTS[look.font].latin}" w:hAnsi="${FONTS[look.font].latin}" w:eastAsia="${FONTS[look.font].wide}" w:cs="${FONTS[look.font].latin}"/>`;
  const size = look.size === base.size ? '' : `<w:sz w:val="${Math.round(look.size * 2)}"/><w:szCs w:val="${Math.round(look.size * 2)}"/>`;
  const parts = [
    font, look.bold ? '<w:b/><w:bCs/>' : '', look.italic ? '<w:i/><w:iCs/>' : '', look.strike ? '<w:strike/>' : '', look.color === base.color ? '' : `<w:color w:val="${hex(look.color)}"/>`,
    size, look.underline ? '<w:u w:val="single"/>' : '', look.raised ? `<w:vertAlign w:val="${look.raised === 'super' ? 'superscript' : 'subscript'}"/>` : '',
  ].join('');
  return parts && `<w:rPr>${parts}</w:rPr>`;
}

/** 文字裡的換行與定位點有自己的標記。 */
const textXml = (text: string) => text.split(/([\t\n])/).filter(Boolean).map((part) => (part === '\t' ? '<w:tab/>' : part === '\n' ? '<w:br/>' : `<w:t xml:space="preserve">${escapeXml(part)}</w:t>`)).join('');

function runXml({ text, look, field, picture }: TextRun, { base, pictures, room }: Context): string {
  if (picture) return drawingXml(picture, pictures.get(picture.figure), room);
  const style = lookXml(look, base);
  if (!field) return `<w:r>${style}${textXml(text)}</w:r>`;
  const code = field === 'page' ? 'PAGE' : 'NUMPAGES';
  return `<w:r>${style}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${style}<w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r>${style}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${style}<w:t>${escapeXml(text)}</w:t></w:r><w:r>${style}<w:fldChar w:fldCharType="end"/></w:r>`;
}

/** 連結的網址要另外登記，這裡只記編號。 */
class Links {
  readonly urls: string[] = [];
  idOf(url: string) {
    let at = this.urls.indexOf(url);
    if (at < 0) at = this.urls.push(url) - 1;
    return `rLink${at + 1}`;
  }
}

function runsXml(runs: readonly TextRun[], context: Context): string {
  const { links } = context;
  let xml = '';
  for (let from = 0; from < runs.length;) {
    const { link } = runs[from]!.look;
    let to = from + 1;
    while (to < runs.length && runs[to]!.look.link === link) to++;
    const inner = runs.slice(from, to).map((run) => runXml(run, context)).join('');
    xml += link && links ? `<w:hyperlink r:id="${links.idOf(link)}" w:history="1">${inner}</w:hyperlink>` : inner;
    from = to;
  }
  return xml;
}

const edgeXml = (name: string, { space, color, width }: Rule) => `<w:${name} w:val="single" w:sz="${Math.min(96, Math.max(2, Math.round(width * 8)))}" w:space="${Math.min(31, Math.round(space))}" w:color="${hex(color)}"/>`;
/** 底色比文字大一圈：用同色的框線把底色往外推。 */
function shadeXml({ color, left, right, top, accent }: NonNullable<Paragraph['shade']>): string {
  const edge = (name: string, space: number) => `<w:${name} w:val="single" w:sz="4" w:space="${Math.round(space)}" w:color="${hex(color)}"/>`;
  return `<w:pBdr>${edge('top', top)}${accent ? edgeXml('left', { ...accent, space: left }) : edge('left', left)}${edge('bottom', top)}${edge('right', right)}</w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="${hex(color)}"/>`;
}

const pageBreak = (needed: boolean) => (needed ? '<w:pageBreakBefore/>' : '');

function indentXml({ align, indent, first, bullet, shade }: Paragraph): string {
  const plain = align === 'center' || align === 'right';
  const inset = shade?.inset ? ` w:right="${twips(shade.inset)}"` : '';
  if (plain || !(indent > 0.5 || first || bullet)) return inset && `<w:ind${inset}/>`;
  return `<w:ind w:left="${twips(indent)}"${inset} ${first < 0 ? `w:hanging="${twips(-first)}"` : `w:firstLine="${twips(first)}"`}/>`;
}

function paragraphXml(block: Paragraph, context: Context): string {
  const { bullets } = context;
  const { level, bullet, align, indent, first, pitch, before, shade, behind, rules, stops, runs, newPage } = block;
  if (bullet && !bullets.includes(bullet)) bullets.push(bullet);
  const tabs = [...(first < 0 && !bullet ? [{ at: indent, right: false, dots: false }] : []), ...stops].filter(({ at }) => at > 1);
  const properties = [
    level ? `<w:pStyle w:val="Heading${level}"/><w:keepNext/>` : '', pageBreak(newPage), bullet ? `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${bullets.indexOf(bullet) + 1}"/></w:numPr>` : '',
    shade ? shadeXml(shade) : rules.top || rules.bottom ? `<w:pBdr>${rules.top ? edgeXml('top', rules.top) : ''}${rules.bottom ? edgeXml('bottom', rules.bottom) : ''}</w:pBdr>` : '',
    tabs.length ? `<w:tabs>${tabs.sort((a, b) => a.at - b.at).map(({ at, right, dots }) => `<w:tab w:val="${right ? 'right' : 'left'}"${dots ? ' w:leader="dot"' : ''} w:pos="${twips(at)}"/>`).join('')}</w:tabs>` : '',
    `<w:spacing w:before="${twips(before)}" w:after="0" w:line="${twips(pitch)}" w:lineRule="atLeast"/>`,
    indentXml(block),
    align === 'left' ? '' : `<w:jc w:val="${ALIGN[align]}"/>`, runs.some(({ picture }) => picture) ? '<w:textAlignment w:val="center"/>' : '',
    // 項目符號的大小與顏色跟著第一個字。
    bullet && runs[0] ? lookXml({ ...runs[0].look, bold: false, italic: false, underline: false, strike: false, raised: null }, context.base) : '',
  ].join('');
  return `<w:p><w:pPr>${properties}</w:pPr>${behind.map((picture) => floatXml(picture, context.pictures.get(picture.figure), picture)).join('')}${runsXml(runs, context)}</w:p>`;
}

const border = (name: string, shown: boolean, color: string) => `<w:${name} w:val="${shown ? 'single' : 'nil'}"${shown ? ` w:sz="4" w:space="0" w:color="${hex(color)}"` : ''}/>`;

function cellXml({ runs, align, shade }: Cell, width: number, merge: string, context: Context): string {
  return `<w:tc><w:tcPr><w:tcW w:w="${twips(width)}" w:type="dxa"/>${merge}${shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${hex(shade)}"/>` : ''}<w:vAlign w:val="center"/></w:tcPr>`
    + `<w:p><w:pPr><w:spacing w:before="20" w:after="20"/>${align === 'left' ? '' : `<w:jc w:val="${ALIGN[align]}"/>`}</w:pPr>${runsXml(runs, context)}</w:p></w:tc>`;
}

function tableXml({ cells, merges, widths, borders, line, indent, heights }: TableBlock, context: Context): string {
  const all = borders === 'all';
  const frame = [border('top', borders !== 'none', line), border('left', all, line), border('bottom', borders !== 'none', line), border('right', all, line), border('insideH', borders !== 'none', line), border('insideV', all, line)].join('');
  const rows = cells.map((row, at) => {
    let xml = '';
    for (let column = 0; column < row.length;) {
      const merge = merges.find((each) => at >= each.row && at < each.row + each.rows && column === each.column);
      const columns = Math.min(merge?.columns ?? 1, row.length - column);
      const width = widths.slice(column, column + columns).reduce((sum, each) => sum + each, 0);
      const marks = `${columns > 1 ? `<w:gridSpan w:val="${columns}"/>` : ''}${merge && merge.rows > 1 ? (merge.row === at ? '<w:vMerge w:val="restart"/>' : '<w:vMerge/>') : ''}`;
      xml += cellXml(row[column]!, width, marks, context);
      column += columns;
    }
    return `<w:tr><w:trPr><w:cantSplit/>${heights[at] ? `<w:trHeight w:val="${twips(heights[at])}" w:hRule="atLeast"/>` : ''}${at === 0 && cells.length > 3 ? '<w:tblHeader/>' : ''}</w:trPr>${xml}</w:tr>`;
  }).join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="${twips(widths.reduce((sum, width) => sum + width, 0))}" w:type="dxa"/><w:tblInd w:w="${twips(indent)}" w:type="dxa"/><w:tblBorders>${frame}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>`
    + `<w:tblGrid>${widths.map((width) => `<w:gridCol w:w="${twips(width)}"/>`).join('')}</w:tblGrid>${rows}</w:tbl>`;
}

/** 表格前後要有段落；高度盡量小，當作和上下文字的距離。 */
const gapXml = (height: number, newPage = false) => `<w:p><w:pPr>${pageBreak(newPage)}<w:spacing w:before="0" w:after="0" w:line="${Math.max(20, twips(height))}" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/></w:rPr></w:pPr></w:p>`;

const graphicXml = (index: number, size: string) => `<a:graphic xmlns:a="${DRAWING}/main"><a:graphicData uri="${DRAWING}/picture"><pic:pic xmlns:pic="${DRAWING}/picture"><pic:nvPicPr><pic:cNvPr id="${index}" name="圖片 ${index}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rImage${index}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
  + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`;

function drawingXml({ figure }: Picture, index: number | undefined, room: Size): string {
  if (!index) return '';
  const [width, height] = [figure.right - figure.left, figure.bottom - figure.top];
  const scale = Math.min(1, room.width / width, room.height / height);
  const size = `cx="${Math.round(width * scale * EMU)}" cy="${Math.round(height * scale * EMU)}"`;
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent ${size}/><wp:docPr id="${index}" name="圖片 ${index}"/>`
    + `${graphicXml(index, size)}</wp:inline></w:drawing></w:r>`;
}

function pictureXml(block: PictureBlock, { pictures, room }: Context): string {
  const { figure, align, before, newPage } = block;
  const drawing = drawingXml(block, pictures.get(figure), room);
  return drawing && `<w:p><w:pPr>${pageBreak(newPage)}<w:spacing w:before="${twips(before)}" w:after="0"/>${align === 'left' || align === 'both' ? '' : `<w:jc w:val="${ALIGN[align]}"/>`}</w:pPr>${drawing}</w:p>`;
}

/** 放在文字後面的圖：每頁都有的放在頁首裡，照頁面上的位置；`at` 是離那一行文字多遠，跟著文字移動。 */
function floatXml(picture: Picture, index: number | undefined, at?: { x: number; y: number }, scale = 1): string {
  if (!index) return '';
  const { left, top, right, bottom } = picture.figure;
  const size = `cx="${Math.round((right - left) * scale * EMU)}" cy="${Math.round((bottom - top) * scale * EMU)}"`;
  return `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${index}" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="${at ? 'column' : 'page'}"><wp:posOffset>${Math.round((at?.x ?? left) * EMU)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="${at ? 'line' : 'page'}"><wp:posOffset>${Math.round((at?.y ?? top) * EMU)}</wp:posOffset></wp:positionV><wp:extent ${size}/><wp:wrapNone/><wp:docPr id="${index}" name="圖片 ${index}"/>${graphicXml(index, size)}</wp:anchor></w:drawing></w:r>`;
}

/** 左右並排的幾塊：沒有框線的一列表格。 */
function columnsXml({ cells, height, indent }: ColumnsBlock, context: Context): string {
  const total = cells.reduce((sum, { width }) => sum + width, 0);
  const row = cells.map(({ width, blocks, shade, pad, below, accent }) => {
    const room = { width: Math.max(20, width - pad * 2), height: context.room.height };
    const content = blocks.map((block, at) => blockXml(block, blocks[at + 1], { ...context, room })).join('');
    return `<w:tc><w:tcPr><w:tcW w:w="${twips(width)}" w:type="dxa"/>${accent ? `<w:tcBorders>${edgeXml('left', accent)}</w:tcBorders>` : ''}${shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${hex(shade)}"/>` : ''}<w:tcMar><w:left w:w="${twips(pad)}" w:type="dxa"/>${below ? `<w:bottom w:w="${twips(below)}" w:type="dxa"/>` : ''}<w:right w:w="${twips(pad)}" w:type="dxa"/></w:tcMar></w:tcPr>${content.endsWith('</w:p>') ? content : `${content}${gapXml(1)}`}</w:tc>`;
  }).join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="${twips(total)}" w:type="dxa"/><w:tblInd w:w="${twips(indent)}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>`
    + `<w:tblGrid>${cells.map(({ width }) => `<w:gridCol w:w="${twips(width)}"/>`).join('')}</w:tblGrid><w:tr>${height ? `<w:trPr><w:trHeight w:val="${twips(height)}" w:hRule="atLeast"/></w:trPr>` : ''}${row}</w:tr></w:tbl>`;
}

function blockXml(block: Block, after: Block | undefined, context: Context): string {
  if (block.kind === 'text') return paragraphXml(block, context);
  if (block.kind === 'picture') return pictureXml(block, context);
  if (block.kind === 'cover') return gapXml(1, block.newPage).replace('</w:p>', `${floatXml(block, context.pictures.get(block.figure), undefined, fitOf(block.figure.right, block.figure.bottom))}</w:p>`);
  // 兩個表格中間、格子和頁面的最後面都要有段落。
  const next = after !== undefined && after.kind !== 'table' && after.kind !== 'columns';
  return `${block.before > 0 || block.newPage ? gapXml(block.before, block.newPage) : ''}${block.kind === 'table' ? tableXml(block, context) : columnsXml(block, context)}${next ? '' : gapXml(1)}`;
}

function sectionXml({ size, margin }: Section, first: boolean, document: PdfDocument): string {
  const [header, footer] = [document.header.length > 0 || document.floats.length > 0, document.footer.length > 0];
  const edge = (value: number) => twips(Math.max(0, value));
  const fit = fitOf(size.width, size.height);
  // 字型不同時高度會差一點，下面多留幾點，寫滿的一頁才不會多出一行到下一頁。
  const bottom = Math.max(document.footer.length ? 40 : Math.min(18, margin.bottom), margin.bottom - 14);
  return `<w:sectPr>${header ? '<w:headerReference w:type="default" r:id="rHeader"/>' : ''}${footer ? '<w:footerReference w:type="default" r:id="rFooter"/>' : ''}<w:pgSz w:w="${twips(size.width * fit)}" w:h="${twips(size.height * fit)}"${size.width > size.height ? ' w:orient="landscape"' : ''}/>`
    + `<w:pgMar w:top="${edge(margin.top)}" w:right="${edge(margin.right)}" w:bottom="${edge(Math.min(margin.bottom, bottom))}" w:left="${edge(margin.left)}" w:header="${edge(margin.top * 0.45)}" w:footer="${edge(margin.bottom * 0.4)}" w:gutter="0"/>${first && document.firstNumber !== 1 && document.firstNumber >= 0 ? `<w:pgNumType w:start="${document.firstNumber}"/>` : ''}${first && document.bareFirst ? '<w:titlePg/>' : ''}</w:sectPr>`;
}

function stylesXml(document: PdfDocument): string {
  const { body } = document;
  const font = FONTS[body.font];
  const headings = ([1, 2, 3] as const).map((level) => {
    // 樣式先照文件裡第一個這一層的標題，沒有就比內文大一點。
    const sample = document.sections.flatMap(({ blocks }) => blocks).find((block): block is Paragraph => block.kind === 'text' && block.level === level)?.runs[0]?.look;
    const look: TextLook = { ...body, ...(sample ?? { size: body.size * [1.6, 1.35, 1.15][level - 1]!, bold: true }), raised: null, link: null, underline: false, strike: false };
    return `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:outlineLvl w:val="${level - 1}"/></w:pPr>${lookXml(look, body)}</w:style>`;
  }).join('');
  return `${XML_HEAD}<w:styles xmlns:w="${MAIN}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font.latin}" w:hAnsi="${font.latin}" w:eastAsia="${font.wide}" w:cs="${font.latin}"/><w:color w:val="${hex(body.color)}"/><w:sz w:val="${Math.round(body.size * 2)}"/><w:szCs w:val="${Math.round(body.size * 2)}"/><w:lang w:val="en-US" w:eastAsia="zh-TW"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>`
    + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${headings}</w:styles>`;
}

const numberingXml = (bullets: readonly string[]) => `${XML_HEAD}<w:numbering xmlns:w="${MAIN}">${bullets.map((bullet, index) => `<w:abstractNum w:abstractNumId="${index}"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${escapeXml(bullet)}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="360" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>`).join('')}`
  + `${bullets.map((_, index) => `<w:num w:numId="${index + 1}"><w:abstractNumId w:val="${index}"/></w:num>`).join('')}</w:numbering>`;

/** 文件裡要用到的每一張圖，照順序。 */
export function picturesOf({ sections, header, footer, floats }: PdfDocument): Picture[] {
  const within = (blocks: readonly Block[]): Picture[] => blocks.flatMap((block): Picture[] => {
    if (block.kind === 'picture' || block.kind === 'cover') return [block];
    if (block.kind === 'text') return [...block.behind, ...block.runs.flatMap(({ picture }) => picture ?? [])];
    return block.kind === 'columns' ? block.cells.flatMap((cell) => within(cell.blocks)) : [];
  });
  return [...sections.flatMap(({ blocks }) => within(blocks)), ...within(header), ...within(footer), ...floats];
}

/** 產生 Word 檔。圖片照原本的位置排在文字之間，不會蓋住文字。 */
export async function buildDocx(document: PdfDocument, pictures: readonly DocxPicture[]): Promise<Blob> {
  const { sections, body: base } = document;
  const links = new Links();
  const bullets: string[] = [];
  const placed = new Map(pictures.map(({ figure }, index) => [figure, index + 1]));
  const contextOf = ({ size, margin }: Section): Context => ({ base, links, bullets, pictures: placed, room: { width: size.width - margin.left - margin.right, height: size.height - margin.top - margin.bottom } });
  const content = sections.map((section, index) => {
    const context = contextOf(section);
    const blocks = section.blocks.map((block, at) => blockXml(block, section.blocks[at + 1], context)).join('');
    const end = sectionXml(section, index === 0, document);
    return index === sections.length - 1 ? blocks + (blocks ? '' : '<w:p/>') + end : `${blocks}<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>${end}</w:pPr></w:p>`;
  }).join('');
  const spaces = `xmlns:w="${MAIN}" xmlns:r="${RELATION}" xmlns:wp="${DRAWING}/wordprocessingDrawing"`;
  const files = await Promise.all(pictures.map(async ({ blob }, index) => ({ name: `word/media/image${index + 1}.${blob.type === 'image/png' ? 'png' : 'jpg'}`, content: new Uint8Array(await blob.arrayBuffer()) })));
  const parts = (['header', 'footer'] as const).filter((name) => document[name].length || (name === 'header' && document.floats.length));
  const relation = (id: string, kind: string, target: string, more = '') => `<Relationship Id="${id}" Type="${RELATION}/${kind}" Target="${escapeXml(target)}"${more}/>`;
  const override = (name: string, kind: string) => `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml"/>`;
  const images = (used: readonly DocxPicture[]) => used.map(({ figure }) => relation(`rImage${placed.get(figure)!}`, 'image', files[placed.get(figure)! - 1]!.name.slice(5))).join('');
  return zipOffice([
    { name: '[Content_Types].xml', content: `${XML_HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/>${override('document', 'document.main')}${override('styles', 'styles')}${override('settings', 'settings')}${override('numbering', 'numbering')}${parts.map((name) => override(name, name)).join('')}</Types>` },
    { name: '_rels/.rels', content: `${XML_HEAD}<Relationships xmlns="${PACKAGE}/relationships">${relation('rId1', 'officeDocument', 'word/document.xml')}</Relationships>` },
    { name: 'word/document.xml', content: `${XML_HEAD}<w:document ${spaces}><w:body>${content}</w:body></w:document>` },
    { name: 'word/_rels/document.xml.rels', content: `${XML_HEAD}<Relationships xmlns="${PACKAGE}/relationships">${relation('rStyles', 'styles', 'styles.xml')}${relation('rSettings', 'settings', 'settings.xml')}${relation('rNumbering', 'numbering', 'numbering.xml')}${parts.map((name) => relation(name === 'header' ? 'rHeader' : 'rFooter', name, `${name}.xml`)).join('')}${images(pictures)}${links.urls.map((url) => relation(links.idOf(url), 'hyperlink', url, ' TargetMode="External"')).join('')}</Relationships>` },
    { name: 'word/styles.xml', content: stylesXml(document) },
    { name: 'word/settings.xml', content: `${XML_HEAD}<w:settings xmlns:w="${MAIN}"><w:defaultTabStop w:val="480"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>` },
    { name: 'word/numbering.xml', content: numberingXml(bullets) },
    ...parts.flatMap((name) => {
      const tag = name === 'header' ? 'hdr' : 'ftr';
      const context = { ...contextOf(sections[0]!), links: null };
      const floats = name === 'header' ? document.floats.map((picture) => floatXml(picture, placed.get(picture.figure))).join('') : '';
      const used = pictures.filter(({ figure }) => (name === 'header' && document.floats.some((each) => each.figure === figure)) || document[name].some(({ runs }) => runs.some(({ picture }) => picture?.figure === figure)));
      const content = document[name].map((block) => paragraphXml(block, context)).join('') || gapXml(1);
      return [
        ...(used.length ? [{ name: `word/_rels/${name}.xml.rels`, content: `${XML_HEAD}<Relationships xmlns="${PACKAGE}/relationships">${images(used)}</Relationships>` }] : []),
        // 圖片掛在第一段後面。
        { name: `word/${name}.xml`, content: `${XML_HEAD}<w:${tag} ${spaces}>${content.replace('</w:p>', `${floats}</w:p>`)}</w:${tag}>` },
      ];
    }),
    ...files,
  ], DOCX_TYPE);
}
