import { escapeXml, XML_HEAD, zipOffice } from './office-zip';
import type { TextRun } from './pdf-blocks';
import { centreOf, type Slide, type SlideParagraph, type SlideText } from './pdf-slides';
import { WIDE } from './pdf-text';
import { slideFonts } from './slide-fonts';

export const PPTX_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/** 一張投影片要放的圖。背景是同一個顏色時只給顏色。 */
export interface SlideArt { background: { blob: Blob } | { color: string }; photos: Blob[] }

const MAIN = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const RELATION = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const SPACES = `xmlns:a="${DRAWING}" xmlns:r="${RELATION}" xmlns:p="${MAIN}"`;
const EMU = 12700;
/** PowerPoint 的投影片每邊是 1 到 56 吋。 */
const [SMALLEST, LARGEST] = [72, 4032];

/** PowerPoint 的單行間距是字級的 1.2 倍，基線在 1 倍的地方；和字型無關。 */
const LINE = 1.2;
const BASE = 1;
/** 一行裡最大的字決定行高。 */
const sizeOf = (runs: readonly TextRun[]) => Math.max(1, ...runs.map(({ look }) => look.size));

const emu = (points: number) => Math.round(points * EMU);
const hex = (color: string) => color.slice(1).toUpperCase();
const solid = (color: string) => `<a:solidFill><a:srgbClr val="${hex(color)}"/></a:solidFill>`;

/** 投影片裡的連結與圖片要另外登記，這裡只記編號。 */
class Relations {
  readonly list: Array<{ type: string; target: string; outside?: boolean }> = [];
  add(type: string, target: string, outside = false): string {
    let at = this.list.findIndex((each) => each.target === target);
    if (at < 0) at = this.list.push({ type, target, outside }) - 1;
    return `rId${at + 1}`;
  }
}

function runXml({ text, look }: TextRun, fit: number, scale: number, links: Relations): string {
  const { latin, east } = slideFonts(look);
  const size = Math.min(400_000, Math.max(100, Math.round(look.size * scale * 100)));
  const attributes = [`sz="${size}"`, look.bold && 'b="1"', look.italic && 'i="1"', look.underline && 'u="sng"', look.strike && 'strike="sngStrike"', fit && `spc="${Math.round(fit * scale * 100)}"`, look.raised && `baseline="${look.raised === 'super' ? 30000 : -25000}"`].filter(Boolean).join(' ');
  // 連結預設會變成佈景主題的顏色，這個延伸標記讓它維持文字的顏色。
  const link = look.link ? `<a:hlinkClick r:id="${links.add('hyperlink', look.link, true)}"><a:extLst><a:ext uri="{A12FA001-AC4F-418D-AE19-62706E023703}"><ahyp:hlinkClr xmlns:ahyp="http://schemas.microsoft.com/office/drawing/2018/hyperlinkcolor" val="tx"/></a:ext></a:extLst></a:hlinkClick>` : '';
  const style = `lang="${WIDE.test(text) ? 'zh-TW' : 'en-US'}" ${attributes} dirty="0"`;
  return `<a:r><a:rPr ${style}>${solid(look.color)}<a:latin typeface="${latin}"/><a:ea typeface="${east}"/><a:cs typeface="${latin}"/>${link}</a:rPr><a:t>${escapeXml(text)}</a:t></a:r>`;
}

/** 行距是單行間距的幾倍；自動換行的段落照原本的距離，其他的只在太擠時縮小。 */
function spacingOf({ paragraphs }: SlideText): number {
  const ratios = paragraphs.flatMap(({ runs, pitch, step }, index) => {
    const single = sizeOf(runs) * LINE;
    return [...(pitch ? [pitch / single] : []), ...(index && step < single ? [step / single] : [])];
  });
  return ratios.length ? Math.min(3, Math.max(0.5, Math.min(...ratios))) : 1;
}

function paragraphXml(paragraph: SlideParagraph, index: number, text: SlideText, spacing: number, scale: number, links: Relations): string {
  const { runs, bullet, left, hang, step } = paragraph;
  // 除了第一段，和上一段之間多出來的距離放在段落前面。
  const extra = index ? step - spacing * sizeOf(runs) * LINE : 0;
  const mark = bullet ? `<a:buClr><a:srgbClr val="${hex(bullet.color)}"/></a:buClr>${Math.abs(bullet.scale - 1) > 0.05 ? `<a:buSzPts val="${Math.min(400_000, Math.max(100, Math.round(bullet.scale * sizeOf(runs) * scale * 100)))}"/>` : ''}<a:buFont typeface="Arial"/><a:buChar char="${escapeXml(bullet.mark)}"/>` : '<a:buNone/>';
  const attributes = `marL="${emu(left * scale)}" indent="${emu(-hang * scale)}" algn="${{ left: 'l', center: 'ctr', right: 'r', justify: 'just' }[text.align]}"`;
  const space = [
    `<a:lnSpc><a:spcPct val="${Math.round(spacing * 100_000)}"/></a:lnSpc>`, `<a:spcBef><a:spcPts val="${Math.min(158_400, Math.max(0, Math.round(extra * scale * 100)))}"/></a:spcBef>`, '<a:spcAft><a:spcPts val="0"/></a:spcAft>',
  ].join('');
  return `<a:p><a:pPr ${attributes}>${space}${mark}</a:pPr>${runs.map((run) => runXml(run, paragraph.fit, scale, links)).join('')}</a:p>`;
}

interface Place { scale: number; x: number; y: number }

/** 文字方塊在投影片上的位置；邊界是 0，字才會落在原本的地方。 */
export function boxOf(text: SlideText): { left: number; right: number; top: number; bottom: number; spacing: number } {
  const spacing = spacingOf(text);
  const [first, last] = [sizeOf(text.paragraphs[0]!.runs), sizeOf(text.paragraphs.at(-1)!.runs)];
  // 會自動換行的留一點空間，字型寬一點點也不會多出一行。
  const slack = text.wraps && text.align !== 'justify' ? sizeOf(text.paragraphs.flatMap(({ runs }) => runs)) * 0.35 : 0;
  return {
    left: text.left - (text.align === 'left' ? 0 : slack), right: text.right + (text.align === 'right' ? 0 : slack),
    // 行距也會改變第一行的位置。
    top: text.base - first * (BASE + (spacing - 1) * LINE), bottom: text.last + last * (LINE - BASE), spacing,
  };
}

function textXml(text: SlideText, id: number, { scale, x, y }: Place, links: Relations): string {
  const { left, right, top, bottom, spacing } = boxOf(text);
  const centre = centreOf({ turn: text.turn, left, right }, top, bottom);
  // 直書的方塊本來就是直的，不必再轉。
  const upright = text.vertical && Math.abs(text.turn - 90) < 3;
  const [width, height] = upright ? [bottom - top, right - left] : [right - left, bottom - top];
  const turn = upright ? 0 : Math.round((((text.turn % 360) + 360) % 360) * 60_000);
  const name = escapeXml(text.paragraphs.map(({ runs }) => runs.map((run) => run.text).join('')).join(' ').trim().slice(0, 30));
  return [
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`,
    `<p:spPr><a:xfrm${turn ? ` rot="${turn}"` : ''}><a:off x="${emu(x + (centre.x - width / 2) * scale)}" y="${emu(y + (centre.y - height / 2) * scale)}"/><a:ext cx="${Math.max(1, emu(width * scale))}" cy="${Math.max(1, emu(height * scale))}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>`,
    `<p:txBody><a:bodyPr${upright ? ' vert="eaVert"' : ''} wrap="${text.wraps ? 'square' : 'none'}" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/>`,
    ...text.paragraphs.map((paragraph, index) => paragraphXml(paragraph, index, text, spacing, scale, links)),
    '</p:txBody></p:sp>',
  ].join('');
}

const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const relationsXml = (list: Relations['list']) => `${XML_HEAD}<Relationships xmlns="${PACKAGE}/relationships">${list.map(({ type, target, outside }, index) => `<Relationship Id="rId${index + 1}" Type="${RELATION}/${type}" Target="${escapeXml(target)}"${outside ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;

/** 一模一樣的圖只放一份；每頁的背景常常相同。 */
class Media {
  readonly parts: Array<{ name: string; content: Uint8Array<ArrayBuffer> }> = [];
  private readonly known = new Map<string, string>();
  async add(blob: Blob): Promise<string> {
    const content = new Uint8Array(await blob.arrayBuffer());
    let hash = 0xcbf29ce484222325n;
    // 每隔一段取一點就夠分辨，再加上大小。
    for (let at = 0; at < content.length; at += Math.max(1, content.length >> 12)) hash = BigInt.asUintN(64, (hash ^ BigInt(content[at]!)) * 0x100000001b3n);
    const key = `${content.length} ${hash}`;
    const ready = this.known.get(key);
    if (ready) return ready;
    const name = `image${this.parts.length + 1}.${blob.type === 'image/jpeg' ? 'jpeg' : 'png'}`;
    this.parts.push({ name: `ppt/media/${name}`, content });
    this.known.set(key, `../media/${name}`);
    return `../media/${name}`;
  }
}

function themeXml(): string {
  const colors = [['dk1', '000000'], ['lt1', 'FFFFFF'], ['dk2', '44546A'], ['lt2', 'E7E6E6'], ['accent1', '4472C4'], ['accent2', 'ED7D31'], ['accent3', 'A5A5A5'], ['accent4', 'FFC000'], ['accent5', '5B9BD5'], ['accent6', '70AD47'], ['hlink', '0563C1'], ['folHlink', '954F72']]
    .map(([name, color]) => `<a:${name}><a:srgbClr val="${color}"/></a:${name}>`).join('');
  const font = `<a:latin typeface="Arial"/><a:ea typeface="微軟正黑體"/><a:cs typeface="Arial"/>`;
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const line = `<a:ln w="6350">${fill}</a:ln>`;
  const effect = '<a:effectStyle><a:effectLst/></a:effectStyle>';
  return `${XML_HEAD}<a:theme xmlns:a="${DRAWING}" name="Office"><a:themeElements><a:clrScheme name="Office">${colors}</a:clrScheme><a:fontScheme name="Office"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${line.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${effect.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

/** 投影片的大小照最多頁用的尺寸，其他大小的頁縮放後放中間。 */
export function deckSize(slides: readonly Slide[]): { width: number; height: number } {
  const counts = new Map<string, { count: number; size: Slide['size'] }>();
  for (const { size } of slides) {
    const key = `${Math.round(size.width)} ${Math.round(size.height)}`;
    counts.set(key, { count: (counts.get(key)?.count ?? 0) + 1, size });
  }
  const { size } = [...counts.values()].reduce((best, each) => (each.count > best.count ? each : best));
  const scale = Math.min(LARGEST / Math.max(size.width, size.height), Math.max(1, SMALLEST / Math.min(size.width, size.height)));
  return { width: Math.max(SMALLEST, size.width * scale), height: Math.max(SMALLEST, size.height * scale) };
}

/** 把每一頁寫成一張投影片。`artOf` 依序給出每頁的背景與照片。 */
export async function buildPptx(slides: readonly Slide[], artOf: (slide: Slide, index: number) => Promise<SlideArt>): Promise<Blob> {
  const deck = deckSize(slides);
  const media = new Media();
  const parts: Array<{ name: string; content: string | Uint8Array<ArrayBuffer> }> = [];
  for (const [index, slide] of slides.entries()) {
    const art = await artOf(slide, index);
    const links = new Relations();
    links.add('slideLayout', '../slideLayouts/slideLayout1.xml');
    const scale = Math.min(deck.width / slide.size.width, deck.height / slide.size.height);
    const place = { scale, x: (deck.width - slide.size.width * scale) / 2, y: (deck.height - slide.size.height * scale) / 2 };
    const whole = Math.max(place.x, place.y) < 0.5;
    const picture = async (blob: Blob, id: number, name: string, { left, top, right, bottom }: { left: number; top: number; right: number; bottom: number }) => (
      `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${name}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${links.add('image', await media.add(blob))}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${emu(place.x + left * scale)}" y="${emu(place.y + top * scale)}"/><a:ext cx="${emu((right - left) * scale)}" cy="${emu((bottom - top) * scale)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
    );
    let id = 2;
    let background = '';
    const shapes: string[] = [];
    if ('color' in art.background) {
      if (art.background.color !== '#ffffff') background = `<p:bg><p:bgPr>${solid(art.background.color)}<a:effectLst/></p:bgPr></p:bg>`;
    } else if (whole) {
      background = `<p:bg><p:bgPr><a:blipFill dpi="0" rotWithShape="1"><a:blip r:embed="${links.add('image', await media.add(art.background.blob))}"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>`;
    } else shapes.push(await picture(art.background.blob, id++, '背景', { left: 0, top: 0, right: slide.size.width, bottom: slide.size.height }));
    for (const [at, blob] of art.photos.entries()) shapes.push(await picture(blob, id++, `圖片 ${at + 1}`, slide.photos[at]!));
    for (const text of slide.texts) shapes.push(textXml(text, id++, place, links));
    parts.push(
      { name: `ppt/slides/slide${index + 1}.xml`, content: `${XML_HEAD}<p:sld ${SPACES}><p:cSld>${background}<p:spTree>${GROUP}${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>` },
      { name: `ppt/slides/_rels/slide${index + 1}.xml.rels`, content: relationsXml(links.list) },
    );
  }
  const count = slides.length;
  const types = [
    ['ppt/presentation.xml', 'presentation.main'], ['ppt/slideMasters/slideMaster1.xml', 'slideMaster'], ['ppt/slideLayouts/slideLayout1.xml', 'slideLayout'], ...slides.map((_, index) => [`ppt/slides/slide${index + 1}.xml`, 'slide']),
  ].map(([name, kind]) => `<Override PartName="/${name}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.${kind}+xml"/>`).join('');
  const sheet = (tag: string, more: string) => `${XML_HEAD}<p:${tag} ${SPACES}${tag === 'sldLayout' ? ' type="blank" preserve="1"' : ''}><p:cSld${tag === 'sldLayout' ? ' name="Blank"' : ''}>${tag === 'sldMaster' ? '<p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>' : ''}<p:spTree>${GROUP}</p:spTree></p:cSld>${more}</p:${tag}>`;
  return zipOffice([
    { name: '[Content_Types].xml', content: `${XML_HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>${types}<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>` },
    { name: '_rels/.rels', content: relationsXml([{ type: 'officeDocument', target: 'ppt/presentation.xml' }]) },
    { name: 'ppt/presentation.xml', content: `${XML_HEAD}<p:presentation ${SPACES} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${emu(deck.width)}" cy="${emu(deck.height)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>` },
    { name: 'ppt/_rels/presentation.xml.rels', content: relationsXml([{ type: 'slideMaster', target: 'slideMasters/slideMaster1.xml' }, { type: 'theme', target: 'theme/theme1.xml' }, ...Array.from({ length: count }, (_, index) => ({ type: 'slide', target: `slides/slide${index + 1}.xml` }))]) },
    { name: 'ppt/theme/theme1.xml', content: themeXml() },
    { name: 'ppt/slideMasters/slideMaster1.xml', content: sheet('sldMaster', '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles>') },
    { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', content: relationsXml([{ type: 'slideLayout', target: '../slideLayouts/slideLayout1.xml' }, { type: 'theme', target: '../theme/theme1.xml' }]) },
    { name: 'ppt/slideLayouts/slideLayout1.xml', content: sheet('sldLayout', '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>') },
    { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', content: relationsXml([{ type: 'slideMaster', target: '../slideMasters/slideMaster1.xml' }]) },
    ...parts, ...media.parts,
  ], PPTX_TYPE);
}
