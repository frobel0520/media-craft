import {
  decodePDFRawStream, PDFArray, PDFDict, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFStream, PDFString,
  type PDFContext, type PDFDocument, type PDFObject,
} from 'pdf-lib';
import { bareJpeg } from './pdf-compress';
import { describePdfFailure } from './pdf-files';
import { countAnnotations, isMarkup, listAnnotations } from './pdf-flatten';
import type { PdfInfo, PdfInfoField, PdfInfoTexts } from './pdf-limits';
import { editPdf, loadPdf } from './pdf-stamp';
import { dropUnreachable } from './pdf-unused';

const name = (value: string) => PDFName.of(value);

/** 可以修改的欄位，以及在兩種格式裡的名稱。 */
const FIELDS: Record<PdfInfoField, readonly [key: string, xmp: string]> = {
  title: ['Title', 'dc:title'], author: ['Author', 'dc:creator'], subject: ['Subject', 'dc:description'], keywords: ['Keywords', 'pdf:Keywords'],
};
const FIELD_NAMES = Object.keys(FIELDS) as PdfInfoField[];
/** 只能看或清除的欄位。 */
const OTHERS = [
  ['製作的軟體', 'Creator', 'xmp:CreatorTool'], ['轉成 PDF 的軟體', 'Producer', 'pdf:Producer'],
  ['建立時間', 'CreationDate', 'xmp:CreateDate'], ['修改時間', 'ModDate', 'xmp:ModifyDate'],
] as const;
const KNOWN = new Set([...Object.values(FIELDS).map(([key]) => key), ...OTHERS.map(([, key]) => key), 'Trapped']);
const LONGEST = 200;

export function textOf(value: PDFObject | undefined): string {
  if (value instanceof PDFName) return value.decodeText();
  if (!(value instanceof PDFString || value instanceof PDFHexString)) return '';
  const bytes = value.asBytes();
  // PDF 2.0 可以用 UTF-8 存。
  return (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? new TextDecoder().decode(bytes) : value.decodeText()).replace(/\0+$/, '').trim();
}

/** 「D:20190501120000+08'00'」換成「2019/05/01 12:00」，XMP 的「2019-05-01T12:00:00+08:00」也可以；`iso` 時換成 XMP 用的寫法。 */
export function readPdfDate(text: string, iso = false): string {
  const found = /^(?:D:)?(\d{4})-?(\d\d)?-?(\d\d)?(?:T?(\d\d):?(\d\d):?(\d\d)?)?\s*(?:(Z)|([+-]\d\d)[':]?(\d\d)?)?/.exec(text);
  if (!found) return iso ? '' : text;
  const [, year, month = '01', day = '01', hour, minute, second = '00', utc, zone, zoneMinute = '00'] = found;
  if (!iso) return `${year}/${month}/${day}${hour ? ` ${hour}:${minute}` : ''}`;
  return `${year}-${month}-${day}${hour ? `T${hour}:${minute}:${second}${zone ? `${zone}:${zoneMinute}` : utc ?? ''}` : ''}`;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (text: string) => text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (whole, hex?: string, decimal?: string, word?: string) => {
  if (word) return ENTITIES[word] ?? whole;
  const code = hex ? parseInt(hex, 16) : Number(decimal);
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});
const escape = (text: string) => text.replace(/[<>&"]/g, (char) => `&#${char.charCodeAt(0)};`);

/** 從 XMP 找一個欄位；可能寫成標籤，也可能寫成屬性。Worker 裡沒有 XML 解析器。 */
export function fromXmp(xml: string, key: string): string {
  const element = new RegExp(`<${key}(?:\\s[^>]*)?>([\\s\\S]*?)</${key}>`).exec(xml)?.[1];
  if (element === undefined) return unescape(new RegExp(`\\s${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(xml)?.slice(1).find(Boolean) ?? '').trim();
  const items = [...element.matchAll(/<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/g)].map(([, item]) => item!);
  return unescape((items.length ? items : [element]).map((item) => item.replace(/<[^>]*>/g, '').trim()).filter(Boolean).join('、'));
}

function readXmp({ catalog }: PDFDocument): string {
  const stream = catalog.lookup(name('Metadata'));
  if (!(stream instanceof PDFRawStream)) return '';
  try {
    const bytes = decodePDFRawStream(stream).decode();
    const wide = bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8';
    return new TextDecoder(wide).decode(bytes);
  } catch {
    return '';
  }
}

const infoDict = ({ context }: PDFDocument): PDFDict | null => {
  const info = context.trailerInfo.Info && context.lookup(context.trailerInfo.Info);
  return info instanceof PDFDict ? info : null;
};

/** 照片原檔直接放進 PDF 時，拍攝地點等資訊也會一起進去。 */
function photosWithInfo(context: PDFContext): Array<[PDFRef, PDFRawStream]> {
  return context.enumerateIndirectObjects().filter((entry): entry is [PDFRef, PDFRawStream] => {
    const [, stream] = entry;
    return stream instanceof PDFRawStream && stream.dict.lookup(name('Subtype')) === name('Image')
      && stream.dict.lookup(name('Filter')) === name('DCTDecode') && hasPhotoInfo(stream.contents);
  });
}

/** JPEG 開頭的 EXIF、XMP 或 IPTC。 */
export function hasPhotoInfo(bytes: Uint8Array): boolean {
  for (let at = 2; bytes[at] === 0xff && at + 4 < bytes.length && bytes[at + 1] !== 0xda;) {
    if (bytes[at + 1] === 0xe1 || bytes[at + 1] === 0xed) return true;
    at += 2 + ((bytes[at + 2]! << 8) | bytes[at + 3]!);
  }
  return false;
}

/** 走完名稱樹，列出附件的檔名。 */
function attachmentsOf({ catalog }: PDFDocument): string[] {
  const names = catalog.lookup(name('Names'));
  const found: string[] = [];
  const visit = (node: PDFObject | undefined, depth: number) => {
    if (!(node instanceof PDFDict) || depth > 20) return;
    const [list, kids] = ['Names', 'Kids'].map((key) => {
      const items = node.lookup(name(key));
      return items instanceof PDFArray ? items.asArray().map((_, at) => items.lookup(at)) : [];
    });
    for (let at = 1; at < list!.length; at += 2) {
      const file = list![at];
      if (file instanceof PDFDict) found.push(textOf(file.lookup(name('UF'))) || textOf(file.lookup(name('F'))) || '沒有檔名');
    }
    for (const kid of kids!) visit(kid, depth + 1);
  };
  visit(names instanceof PDFDict ? names.lookup(name('EmbeddedFiles')) : undefined, 0);
  return found;
}

/** 目前的四個欄位。兩種格式都有時，以大部分軟體顯示的那一份為準。 */
function readTexts(info: PDFDict | null, xmp: string): PdfInfoTexts {
  const read = ([key, tag]: readonly [string, string]) => textOf(info?.lookup(name(key))) || fromXmp(xmp, tag);
  return { title: read(FIELDS.title), author: read(FIELDS.author), subject: read(FIELDS.subject), keywords: read(FIELDS.keywords) };
}

/** 讀出文件資訊，以及表單欄位與註解的數量。 */
export async function readPdfInfo(file: File): Promise<PdfInfo> {
  try {
    const document = await loadPdf(file);
    const info = infoDict(document);
    const xmp = readXmp(document);
    const notes = document.getPages().flatMap((page) => listAnnotations(page).map(({ dict }) => dict).filter(isMarkup));
    const authors = [...new Set(notes.map((note) => textOf(note.lookup(name('T')))).filter(Boolean))];
    const photos = photosWithInfo(document.context).length;
    const rows = [
      ...OTHERS.map(([label, key, tag]) => {
        const text = textOf(info?.lookup(name(key))) || fromXmp(xmp, tag);
        return [label, key.endsWith('Date') && text ? readPdfDate(text) : text] as const;
      }),
      ...(info?.entries() ?? []).filter(([key]) => !KNOWN.has(key.decodeText())).map(([key, value]) => [key.decodeText(), textOf(document.context.lookup(value))] as const),
      ['編輯紀錄', /<xmpMM:(History|Ingredients|DerivedFrom)\b/.test(xmp) && '有'] as const,
      ['註解的作者', authors.join('、')] as const,
      ['照片的拍攝資訊', photos > 0 && `${photos} 張照片`] as const,
    ];
    return {
      texts: readTexts(info, xmp),
      rows: rows.flatMap(([label, value]) => (value ? [{ label, value: value.length > LONGEST ? `${value.slice(0, LONGEST)}…` : value }] : [])),
      attachments: attachmentsOf(document),
      ...countAnnotations(document),
    };
  } catch (error) {
    throw describePdfFailure(file, error);
  }
}

/** 長期保存用的 PDF/A 靠 XMP 裡的這幾項標示，不能弄丟。 */
const STANDARDS = ['pdfaid:part', 'pdfaid:conformance', 'pdfaid:rev', 'pdfaid:amd', 'pdfuaid:part'];

/** 和文件資訊一致的 XMP；沒有內容可以寫時是空的。`keep`：沒有改的欄位照原本的寫。 */
function writeXmp(texts: PdfInfoTexts, info: PDFDict, before: string, keep: PdfInfoTexts | null): string {
  const tag = (key: string, value: string) => (value ? [`<${key}>${escape(value)}</${key}>`] : []);
  const list = (key: string, kind: string, items: string[]) => (items.length ? [
    `<${key}><rdf:${kind}>`, ...items.map((item) => `<rdf:li${kind === 'Alt' ? ' xml:lang="x-default"' : ''}>${escape(item)}</rdf:li>`), `</rdf:${kind}></${key}>`,
  ] : []);
  const text = (field: PdfInfoField) => (keep?.[field] === texts[field] && fromXmp(before, FIELDS[field][1])) || texts[field];
  const others = OTHERS.flatMap(([, key, xmpKey]) => {
    const value = textOf(info.lookup(name(key)));
    return tag(xmpKey, (key.endsWith('Date') ? readPdfDate(value, true) : value) || (keep ? fromXmp(before, xmpKey) : ''));
  });
  const lines = [
    ...STANDARDS.flatMap((key) => tag(key, fromXmp(before, key))),
    ...list('dc:title', 'Alt', [text('title')].filter(Boolean)), ...list('dc:creator', 'Seq', text('author').split('、').filter(Boolean)),
    ...list('dc:description', 'Alt', [text('subject')].filter(Boolean)), ...tag('pdf:Keywords', text('keywords')), ...others,
  ];
  return lines.length ? [
    '<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmp="http://ns.adobe.com/xap/1.0/"'
      + ' xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/">',
    ...lines, '</rdf:Description></rdf:RDF></x:xmpmeta>', '<?xpacket end="w"?>',
  ].join('\n') : '';
}

/** 藏在頁面、圖片與註解裡的資訊。 */
function wipeHidden(document: PDFDocument) {
  const { context } = document;
  for (const [ref, stream] of photosWithInfo(context)) {
    const bare = bareJpeg(stream.contents);
    if (bare) context.assign(ref, PDFRawStream.of(stream.dict, bare.bytes));
  }
  for (const [, object] of context.enumerateIndirectObjects()) {
    const dict = object instanceof PDFStream ? object.dict : object;
    if (dict instanceof PDFDict) for (const key of ['Metadata', 'PieceInfo', 'LastModified']) dict.delete(name(key));
  }
  for (const page of document.getPages()) {
    for (const { dict } of listAnnotations(page)) if (isMarkup(dict)) for (const key of ['T', 'M', 'CreationDate']) dict.delete(name(key));
  }
}

/** 改寫文件資訊。`wipe` 時除了 `texts` 都清掉，包括藏在頁面與照片裡的。 */
export function setPdfInfo(file: File, texts: PdfInfoTexts, wipe: boolean) {
  return editPdf(file, async (document) => {
    const { context, catalog } = document;
    const before = readXmp(document);
    const keep = wipe ? null : readTexts(infoDict(document), before);
    if (wipe) wipeHidden(document);
    const info = (!wipe && infoDict(document)) || context.obj({});
    for (const field of FIELD_NAMES) {
      const key = name(FIELDS[field][0]);
      if (texts[field]) info.set(key, PDFHexString.fromText(texts[field]));
      else info.delete(key);
    }
    context.trailerInfo.Info = info.keys().length ? context.register(info) : undefined;
    const xmp = before && writeXmp(texts, info, before, keep);
    // 說明資料不壓縮，不懂 PDF 的軟體才搜尋得到。
    if (xmp) catalog.set(name('Metadata'), context.register(context.stream(new TextEncoder().encode(xmp), { Type: 'Metadata', Subtype: 'XML' })));
    else catalog.delete(name('Metadata'));
    dropUnreachable(document);
  });
}
