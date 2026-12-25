import {
  ParseSpeeds, PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObjectCopier, PDFRawStream, PDFRef, PDFStream,
  type PDFContext, type PDFObject, type PDFPage,
} from 'pdf-lib';
import { describePdfFailure } from './pdf-files';
import { embeddedJpeg, plainColors, readImage } from './pdf-compress';
import type { FoundPicture, FoundPictures } from './pdf-picture-list';
import { NAMED_RESOURCES, namesIn, RESOURCES, trimResources } from './pdf-resources';

const name = (value: string) => PDFName.of(value);

/** 除了資源清單，柔邊遮罩（SMask 裡的 G）也會畫圖片。 */
const INSIDE = ['SMask', 'G'].map(name);

/** 這一頁畫出來的圖片，照內容裡出現的順序；`seen` 裡的不再列出。 */
function picturesOn({ node }: PDFPage, seen: Set<PDFRef>): PDFRawStream[] {
  const { context } = node;
  const found: PDFRawStream[] = [];

  function visitResources(holder: PDFDict | PDFStream, resources: PDFObject | undefined) {
    if (!(resources instanceof PDFDict)) return;
    const order = [...namesIn(holder, context) ?? []];
    const rank = ([key]: [PDFName, PDFObject]) => (order.indexOf(key) + 1 || Infinity);
    const entries = [...NAMED_RESOURCES].flatMap((category) => {
      const group = resources.lookup(category);
      return group instanceof PDFDict ? group.entries() : [];
    });
    for (const [, entry] of entries.sort((one, other) => (rank(one) < rank(other) ? -1 : rank(one) > rank(other) ? 1 : 0))) visit(entry);
  }

  function visit(entry: PDFObject | undefined) {
    if (entry instanceof PDFRef) {
      if (seen.has(entry)) return;
      seen.add(entry);
    }
    const value = entry && context.lookup(entry);
    const dict = value instanceof PDFStream ? value.dict : value;
    if (!(dict instanceof PDFDict)) return;
    if (dict.lookup(name('Subtype')) === name('Image')) {
      if (value instanceof PDFRawStream) found.push(value);
      return;
    }
    visitResources(value as PDFDict | PDFStream, dict.lookup(RESOURCES));
    for (const key of INSIDE) visit(dict.get(key));
  }

  // 很多軟體讓所有頁面共用一份清單，先只留這一頁用到的，頁次才會對。
  trimResources(node);
  visitResources(node, node.Resources());
  // 圖章與按鈕的外觀；有好幾種狀態時，多一層以狀態命名的清單。
  const notes = node.lookup(name('Annots'));
  for (const note of notes instanceof PDFArray ? notes.asArray().map((each) => context.lookup(each)) : []) {
    const looks = note instanceof PDFDict ? note.lookup(name('AP')) : undefined;
    for (const look of looks instanceof PDFDict ? looks.values() : []) {
      const states = context.lookup(look);
      if (states instanceof PDFDict) states.values().forEach(visit);
      else visit(look);
    }
  }
  return found;
}

const sideOf = (dict: PDFDict, key: string) => {
  const value = dict.lookup(name(key));
  return value instanceof PDFNumber ? value.asNumber() : 0;
};

/** 透明度全部是不透明，等於沒有。解不開時當作有透明。 */
function isOpaque(mask: PDFObject | undefined, context: PDFContext): boolean {
  if (mask === undefined) return true;
  try {
    const image = mask instanceof PDFRawStream ? readImage(mask, context) : null;
    if (image?.source.type !== 'pixels') return false;
    const { rgba } = image.source;
    for (let at = 0; at < rgba.length; at += 4) if (rgba[at] !== 255) return false;
    return true;
  } catch {
    return false;
  }
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, index) => value === b[index]);

/** 不必解碼就能拿來用的 JPEG。 */
function originalJpeg(image: PDFRawStream, context: PDFContext, clear: boolean): Uint8Array | null {
  if (clear || !plainColors(image, context)) return null;
  try {
    return embeddedJpeg(image, context);
  } catch {
    return null;
  }
}

/** 找出每一頁的圖片，同一張只列一次。 */
export async function findPictures(file: File, onProgress: (done: number, total: number) => void): Promise<FoundPictures> {
  try {
    const document = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest });
    const { context } = document;
    const pages = document.getPages();
    const pictures: FoundPicture[] = [];
    const seen = new Set<PDFRef>();
    /** 有的軟體每一頁都存一份相同的商標。 */
    const kept = new Map<string, PDFRawStream[]>();
    const output = await PDFDocument.create();
    const copier = PDFObjectCopier.for(context, output.context);

    for (const [index, page] of pages.entries()) {
      onProgress(index, pages.length);
      for (const image of picturesOn(page, seen)) {
        const { dict, contents } = image;
        const [width, height] = [sideOf(dict, 'Width'), sideOf(dict, 'Height')];
        if (width < 1 || height < 1) continue;
        const [soft, hard] = [dict.lookup(name('SMask')), dict.lookup(name('Mask'))];
        const key = `${width}×${height}/${contents.length}/${soft instanceof PDFRawStream ? soft.contents.length : ''}`;
        const alike = kept.get(key) ?? [];
        if (alike.some((other) => sameBytes(other.contents, contents))) continue;
        kept.set(key, [...alike, image]);

        const clear = hard !== undefined || !isOpaque(soft, context);
        const jpeg = originalJpeg(image, context, clear);
        if (jpeg) {
          pictures.push({ page: index, width, height, source: new Uint8Array(jpeg).buffer, clear: false });
          continue;
        }
        // 單色的圖只有「要不要上色」，本身沒有底色，用白底比較看得懂。
        const stencil = dict.lookup(name('ImageMask')) === PDFBool.True;
        const sheet = output.addPage([width, height]);
        const copy = copier.copy(image);
        for (const extra of ['OC', 'StructParent']) copy.dict.delete(name(extra));
        sheet.node.setXObject(name('Im'), output.context.register(copy));
        sheet.node.set(name('Contents'), output.context.register(output.context.stream(`q ${width} 0 0 ${height} 0 0 cm /Im Do Q`)));
        pictures.push({ page: index, width, height, source: output.getPageCount() - 1, clear: clear && !stencil });
      }
    }
    onProgress(pages.length, pages.length);
    const sheets = output.getPageCount()
      ? new Uint8Array(await output.save({ addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: Infinity })).buffer : null;
    return { pageCount: pages.length, pictures, sheets };
  } catch (error) {
    throw describePdfFailure(file, error);
  }
}
