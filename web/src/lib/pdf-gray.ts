import {
  decodePDFRawStream, PDFArray, PDFBool, PDFDict, PDFFlateStream, PDFName, PDFNumber, PDFObjectParser, PDFRawStream, PDFRef, PDFStream, PDFString,
  type PDFContext, type PDFObject, type PDFPage,
} from 'pdf-lib';
import { grayJpeg } from './jpeg-gray';
import { embeddedJpeg, undoPredictor } from './pdf-compress';
import { numbersOf, readFunction } from './pdf-function';
import type { PdfGrayResult } from './pdf-limits';
import { formatNumber, grayContent, isNeutral, type GrayContent, type InlineImage, type PatternSpace } from './pdf-gray-content';
import { CMYK, GRAY, readSpace, RGB, type ColorSpace } from './pdf-gray-space';
import { RESOURCES } from './pdf-resources';
import { editPdf } from './pdf-stamp';
import { dropUnreachable } from './pdf-unused';
import { deflate, filterRows, joinBytes } from './png';

const name = (value: string) => PDFName.of(value);
const DEVICE_GRAY = name('DeviceGray');
const MAX_IMAGE_PIXELS = 80_000_000;
/** 漸層重新取樣的點數。 */
const SHADES = 1024;

const numberOf = (value: PDFObject | undefined) => (value instanceof PDFNumber ? value.asNumber() : undefined);
const dictOf = (value: PDFObject | undefined) => (value instanceof PDFStream ? value.dict : value instanceof PDFDict ? value : undefined);
/** 顏色陣列：一個數字是灰階，三個是紅綠藍，四個是印刷的四種墨水。 */
const byCount = (count: number) => ({ 1: GRAY, 3: RGB, 4: CMYK })[count];

/** 直接寫在內容裡的圖片用的縮寫。 */
const FULL_NAMES: Record<string, string> = {
  BPC: 'BitsPerComponent', CS: 'ColorSpace', D: 'Decode', DP: 'DecodeParms', F: 'Filter', H: 'Height', IM: 'ImageMask', I: 'Interpolate', W: 'Width',
};
const FULL_VALUES: Record<string, string> = {
  G: 'DeviceGray', RGB: 'DeviceRGB', CMYK: 'DeviceCMYK', I: 'Indexed',
  AHx: 'ASCIIHexDecode', A85: 'ASCII85Decode', LZW: 'LZWDecode', Fl: 'FlateDecode', RL: 'RunLengthDecode', CCF: 'CCITTFaxDecode', DCT: 'DCTDecode',
};

/** 換掉一份文件裡的顏色。同一張圖片或表單可能用在很多頁，只處理一次。 */
class GrayWriter {
  /** 處理過的物件；false 表示裡面還有顏色。 */
  private readonly done = new Map<PDFObject, boolean>();
  /** 已經改成灰階的圖樣寫法，以及原本的顏色寫法。 */
  private readonly patterns = new Map<PDFObject, ColorSpace | null>();

  /** 有沒有換掉任何顏色。 */
  changed = false;

  constructor(private readonly context: PDFContext) {}

  private read(stream: PDFObject | undefined): Uint8Array | null {
    if (stream instanceof PDFFlateStream) return stream.getUnencodedContents();
    return stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : null;
  }

  private space(resources: PDFDict | undefined, key: string): ColorSpace | PatternSpace | null {
    const named = resources?.lookup(name('ColorSpace'));
    const list = named instanceof PDFDict ? named : undefined;
    const entry = list?.get(name(key));
    const value = entry && this.context.lookup(entry);
    if (value && this.patterns.has(value)) return { pattern: true, under: this.patterns.get(value)! };
    if (value === name('Pattern')) return { pattern: true, under: null };
    if (value instanceof PDFArray && value.size() && this.context.lookup(value.get(0)) === name('Pattern')) {
      const under = value.size() > 1 ? readSpace(value.get(1), this.context, list) : null;
      if (!under) return { pattern: true, under };
      // 沒有顏色的圖樣：顏色寫在內容裡，會改成一個數字，這裡也要跟著改。
      const changed = this.context.obj([name('Pattern'), DEVICE_GRAY]);
      this.patterns.set(changed, under);
      if (entry instanceof PDFRef) this.context.assign(entry, changed);
      else list!.set(name(key), changed);
      return { pattern: true, under };
    }
    return readSpace(name(key), this.context, list);
  }

  /** 直接寫在內容裡的圖片搬到資源清單，之後和其他圖片一起處理。 */
  private inline({ settings, data }: InlineImage, resources: PDFDict | undefined): string | null {
    const { context } = this;
    let given: PDFObject;
    try {
      given = PDFObjectParser.forBytes(joinBytes([[0x3c, 0x3c], settings, [0x20, 0x3e, 0x3e]]), context).parseObject();
    } catch {
      return null;
    }
    if (!(given instanceof PDFDict)) return null;
    const full = (value: PDFObject): PDFObject => {
      if (value instanceof PDFArray) return context.obj(value.asArray().map(full) as PDFName[]);
      return value instanceof PDFName ? name(FULL_VALUES[value.decodeText()] ?? value.decodeText()) : value;
    };
    const dict = context.obj({ Type: 'XObject', Subtype: 'Image' }) as PDFDict;
    for (const [key, value] of given.entries()) {
      const title = FULL_NAMES[key.decodeText()] ?? key.decodeText();
      // 名稱可能是資源清單裡取的，剛好和縮寫相同時不能展開。
      if (title !== 'Length' && title !== 'L') dict.set(name(title), title === 'ColorSpace' && value instanceof PDFName && this.space(resources, value.decodeText()) ? value : full(value));
    }
    const space = dict.get(name('ColorSpace'));
    const found = space instanceof PDFName ? this.space(resources, space.decodeText()) : space && readSpace(space, context);
    if (dict.get(name('ImageMask')) === PDFBool.True || (found && 'kind' in found && found.kind === 'gray')) return '';
    if (!resources) return null;
    let group = resources.lookup(name('XObject'));
    if (!(group instanceof PDFDict)) resources.set(name('XObject'), group = context.obj({}) as PDFDict);
    let number = 0;
    while ((group as PDFDict).has(name(`Inline${number}`))) number++;
    (group as PDFDict).set(name(`Inline${number}`), context.register(PDFRawStream.of(dict, data.slice())));
    return `Inline${number}`;
  }

  /** 換掉一段內容的顏色，以及它用到的圖片、圖樣與字型。 */
  private async content(bytes: Uint8Array, resources: PDFDict | undefined, begins: 'gray' | 'inherited'): Promise<GrayContent> {
    const result = grayContent(bytes, begins, (key) => this.space(resources, key), (image) => this.inline(image, resources));
    this.changed ||= result.colored;
    for (const category of ['XObject', 'Pattern', 'Shading', 'Font'] as const) {
      const group = resources?.lookup(name(category));
      if (!(group instanceof PDFDict)) continue;
      for (const key of result.used[category]) {
        const entry = group.get(name(key));
        if (!entry) continue;
        const change = (value: PDFObject) => {
          if (entry instanceof PDFRef) this.context.assign(entry, value);
          else group.set(name(key), value);
        };
        if (!await this.once(entry, () => this.resource(category, this.context.lookup(entry), resources, change))) result.complete = false;
      }
    }
    return result;
  }

  private async once(key: PDFObject, work: () => Promise<boolean>): Promise<boolean> {
    const known = this.done.get(key);
    if (known !== undefined) return known;
    // 先記下來，互相引用時才不會繞圈。
    this.done.set(key, true);
    let complete = false;
    try {
      complete = await work();
    } catch {
      // 讀不出來的就留著，改用去色圖層。
    }
    this.done.set(key, complete);
    return complete;
  }

  private async resource(category: string, value: PDFObject | undefined, resources: PDFDict | undefined, change: (value: PDFObject) => void): Promise<boolean> {
    const dict = dictOf(value);
    if (!value || !dict) return true;
    if (category === 'Shading') return this.shading(value, resources, change);
    if (category === 'Font') return this.font(dict, resources);
    if (category === 'Pattern' && numberOf(dict.lookup(name('PatternType'))) === 2) {
      const entry = dict.get(name('Shading'));
      return entry ? this.shading(this.context.lookup(entry), resources, (next) => dict.set(name('Shading'), next)) : true;
    }
    if (category === 'XObject' && dict.lookup(name('Subtype')) === name('Image')) {
      const next = value instanceof PDFRawStream ? await this.image(value, resources) : null;
      if (next && next !== value) {
        this.changed = true;
        change(next);
      }
      return next !== null;
    }
    return this.form(value, resources, change, category === 'Pattern' ? 'gray' : 'inherited');
  }

  private async form(value: PDFObject, outer: PDFDict | undefined, change: (value: PDFObject) => void, begins: 'gray' | 'inherited'): Promise<boolean> {
    const bytes = this.read(value);
    const dict = dictOf(value);
    if (!bytes || !dict) return true;
    const own = dict.lookup(RESOURCES);
    const result = await this.content(bytes, own instanceof PDFDict ? own : outer, begins);
    if (result.changed) {
      const next = dict.clone(this.context);
      next.delete(name('DecodeParms'));
      next.set(name('Filter'), name('FlateDecode'));
      change(PDFRawStream.of(next, this.context.flateStream(result.bytes).getContents()));
    }
    return result.complete;
  }

  private async font(dict: PDFDict, outer: PDFDict | undefined): Promise<boolean> {
    const glyphs = dict.lookup(name('CharProcs'));
    if (dict.lookup(name('Subtype')) !== name('Type3') || !(glyphs instanceof PDFDict)) return true;
    const own = dict.lookup(RESOURCES);
    let complete = true;
    for (const [key, entry] of glyphs.entries()) {
      const change = (next: PDFObject) => (entry instanceof PDFRef ? this.context.assign(entry, next) : glyphs.set(key, next));
      if (!await this.once(entry, () => this.form(this.context.lookup(entry)!, own instanceof PDFDict ? own : outer, change, 'inherited'))) complete = false;
    }
    return complete;
  }

  /** 漸層：把顏色的變化改成灰階的變化。 */
  private async shading(value: PDFObject | undefined, resources: PDFDict | undefined, change: (value: PDFObject) => void): Promise<boolean> {
    const dict = dictOf(value);
    if (!value || !dict) return true;
    const { context } = this;
    const named = resources?.lookup(name('ColorSpace'));
    const space = readSpace(dict.get(name('ColorSpace')), context, named instanceof PDFDict ? named : undefined);
    if (!space) return false;
    if (space.kind === 'gray') return true;
    const kind = numberOf(dict.lookup(name('ShadingType'))) ?? 0;
    const convert = readFunction(dict.get(name('Function')), context);
    if (!convert) return false;
    const inputs = kind === 1 ? 2 : 1;
    // 網格漸層的範圍寫在 Decode 的最後一組。
    const domain = kind >= 4 ? numbersOf(dict.get(name('Decode')), context)?.slice(-2) : numbersOf(dict.get(name('Domain')), context) ?? (inputs === 2 ? [0, 1, 0, 1] : [0, 1]);
    if (!domain || domain.length < inputs * 2) return false;
    const size = inputs === 2 ? 128 : SHADES;
    const at = (index: number, axis: number) => domain[axis * 2]! + (index / (size - 1)) * (domain[axis * 2 + 1]! - domain[axis * 2]!);
    const samples = Uint8Array.from({ length: size ** inputs }, (_, index) => (
      Math.round(space.toGray(convert(inputs === 2 ? [at(index % size, 0), at(Math.floor(index / size), 1)] : [at(index, 0)])) * 255)
    ));
    const shades = context.flateStream(samples, {
      FunctionType: 0, Domain: domain.slice(0, inputs * 2), Range: [0, 1], Size: Array.from({ length: inputs }, () => size), BitsPerSample: 8,
    });
    const next = dict.clone(context);
    next.set(name('ColorSpace'), DEVICE_GRAY);
    next.set(name('Function'), context.register(shades));
    this.changed = true;
    const background = numbersOf(dict.get(name('Background')), context);
    if (background) next.set(name('Background'), context.obj([space.toGray(background)]));
    change(value instanceof PDFRawStream ? PDFRawStream.of(next, value.contents) : next);
    return true;
  }

  /** 灰階的圖片；本來就沒有顏色時原封不動，不會換算時是 null。 */
  private async image(stream: PDFRawStream, resources: PDFDict | undefined): Promise<PDFRawStream | null> {
    const { context } = this;
    const { dict } = stream;
    if (dict.lookup(name('ImageMask')) === PDFBool.True) return stream;
    const named = resources?.lookup(name('ColorSpace'));
    const space = readSpace(dict.get(name('ColorSpace')), context, named instanceof PDFDict ? named : undefined);
    if (!space) return null;
    if (space.kind === 'gray') return stream;
    const smooth = dict.lookup(name('SMask'));
    if (smooth instanceof PDFStream && smooth.dict.has(name('Matte'))) return null;

    const bits = numberOf(dict.lookup(name('BitsPerComponent'))) ?? 8;
    const decode = numbersOf(dict.get(name('Decode')), context);
    const next = (settings: Record<string, PDFObject>, contents = stream.contents) => {
      const changed = dict.clone(context);
      changed.delete(name('Decode'));
      for (const [key, value] of Object.entries(settings)) changed.set(name(key), value);
      return PDFRawStream.of(changed, contents);
    };
    if (space.count === 1 && bits <= 8) {
      // 一個點只有一個數字：資料不動，只換掉「哪個數字是什麼顏色」的對照表。
      const largest = 2 ** bits - 1;
      const [low, high] = decode ?? (space.palette ? [0, largest] : [0, 1]);
      const table = Uint8Array.from({ length: largest + 1 }, (_, index) => Math.round(space.toGray([low! + (index / largest) * (high! - low!)]) * 255));
      return next({ ColorSpace: context.obj([name('Indexed'), DEVICE_GRAY, largest, context.register(context.flateStream(table))]) });
    }
    // 用顏色決定哪裡透明的圖片，換成灰階後就分不出來了。
    if (dict.lookup(name('Mask')) instanceof PDFArray) return null;

    const filter = dict.lookup(name('Filter'));
    const kind = filter instanceof PDFArray && filter.size() ? context.lookup(filter.get(filter.size() - 1)) : filter;
    const inverted = decode?.every((value, index) => value === 1 - (index % 2)) ?? false;
    if (kind === name('DCTDecode')) {
      if (space.kind !== 'rgb' || (decode && !inverted && !decode.every((value, index) => value === index % 2))) return null;
      const jpeg = embeddedJpeg(stream, context);
      const gray = jpeg && grayJpeg(jpeg);
      if (!gray) return null;
      const changed = next({ ColorSpace: DEVICE_GRAY, Filter: name('DCTDecode'), ...(inverted ? { Decode: context.obj([1, 0]) } : {}) }, gray);
      changed.dict.delete(name('DecodeParms'));
      return changed;
    }

    const gray = this.samples(stream, space, bits, decode);
    if (!gray) return null;
    const width = numberOf(dict.lookup(name('Width')))!;
    return next({
      ColorSpace: DEVICE_GRAY, BitsPerComponent: PDFNumber.of(8), Filter: name('FlateDecode'), DecodeParms: context.obj({ Predictor: 15, Colors: 1, BitsPerComponent: 8, Columns: width }),
    }, await deflate(filterRows(gray, width, 1)));
  }

  /** 沒有失真的圖片：逐點換算。 */
  private samples(stream: PDFRawStream, space: ColorSpace, bits: number, decode: number[] | null): Uint8Array | null {
    const { dict } = stream;
    const [width, height] = [numberOf(dict.lookup(name('Width'))) ?? 0, numberOf(dict.lookup(name('Height'))) ?? 0];
    if (width < 1 || height < 1 || width * height > MAX_IMAGE_PIXELS || (bits !== 8 && bits !== 16)) return null;
    const { count } = space;
    const list = dict.lookup(name('DecodeParms'));
    const params = list instanceof PDFArray ? this.context.lookup(list.get(list.size() - 1)) : list;
    const predictor = params instanceof PDFDict ? numberOf(params.lookup(name('Predictor'))) ?? 1 : 1;
    const unit = (count * bits) / 8;
    if (predictor === 2 && bits !== 8) return null;
    const data = undoPredictor(decodePDFRawStream(stream).decode(), predictor, width, height, unit);
    if (!data) return null;
    const step = bits / 8;
    const range = decode ?? space.range ?? Array.from({ length: count * 2 }, (_, index) => index % 2);
    const gray = new Uint8Array(width * height);
    const color = Array.from({ length: count }, () => 0);
    // 相鄰的點常常同色，記住上一個就不必重算。
    let before = -1;
    let shade = 0;
    for (let at = 0, from = 0; at < gray.length; at++, from += unit) {
      let key = 0;
      for (let index = 0; index < count; index++) key = key * 256 + data[from + index * step]!;
      if (key !== before || count > 6) {
        for (let index = 0; index < count; index++) color[index] = range[index * 2]! + (data[from + index * step]! / 255) * (range[index * 2 + 1]! - range[index * 2]!);
        shade = Math.round(space.toGray(color) * 255);
        before = key;
      }
      gray[at] = shade;
    }
    return gray;
  }

  /** 表單欄位的文字樣式；有些軟體會依它重畫一次。 */
  styles() {
    for (const [, object] of this.context.enumerateIndirectObjects()) {
      if (!(object instanceof PDFDict)) continue;
      const form = object.lookup(name('AcroForm'));
      for (const holder of form instanceof PDFDict ? [object, form] : [object]) {
        const style = holder.lookup(name('DA'));
        if (!(style instanceof PDFString)) continue;
        const result = grayContent(style.asBytes(), 'gray', () => null);
        this.changed ||= result.colored;
        if (result.changed) holder.set(name('DA'), PDFString.of(new TextDecoder('latin1').decode(result.bytes)));
      }
    }
  }

  /** 註解的顏色與外觀。 */
  private async note(annotation: PDFDict): Promise<boolean> {
    const colors = (holder: PDFDict, keys: readonly string[]) => {
      for (const key of keys) {
        const color = numbersOf(holder.get(name(key)), this.context);
        const space = color && byCount(color.length);
        if (!color || !space || space === GRAY) continue;
        this.changed ||= !isNeutral(space, color);
        holder.set(name(key), this.context.obj([space.toGray(color)]));
      }
    };
    colors(annotation, ['C', 'IC']);
    const look = annotation.lookup(name('MK'));
    if (look instanceof PDFDict) colors(look, ['BC', 'BG']);
    const appearance = annotation.lookup(name('AP'));
    let complete = true;
    const visit = async (holder: PDFDict) => {
      for (const [key, entry] of holder.entries()) {
        const value = this.context.lookup(entry);
        if (value instanceof PDFStream) {
          const change = (next: PDFObject) => (entry instanceof PDFRef ? this.context.assign(entry, next) : holder.set(key, next));
          if (!await this.once(entry, () => this.form(value, undefined, change, 'gray'))) complete = false;
        } else if (value instanceof PDFDict) await visit(value);
      }
    };
    if (appearance instanceof PDFDict) await visit(appearance);
    return complete;
  }

  async page({ node }: PDFPage): Promise<{ covered: boolean; notes: boolean }> {
    const { context } = this;
    const contents = node.lookup(name('Contents'));
    const streams = contents instanceof PDFArray ? contents.asArray() : contents ? [node.get(name('Contents'))!] : [];
    const covered = await this.body(node, streams);
    if (covered) this.changed = true;
    // 縮圖是彩色的，留著也和頁面不一樣。
    node.delete(name('Thumb'));
    const annotations = node.Annots();
    let notes = false;
    for (const entry of annotations?.asArray() ?? []) {
      const annotation = context.lookup(entry);
      if (annotation instanceof PDFDict && !await this.once(entry, () => this.note(annotation))) notes = true;
    }
    return { covered, notes };
  }

  /** 頁面的內容；回傳有沒有蓋上去色圖層。 */
  private async body(node: PDFPage['node'], streams: readonly PDFObject[]): Promise<boolean> {
    const { context } = this;
    const save = (bytes: Uint8Array) => context.register(context.flateStream(bytes));
    let pieces: ArrayLike<number>[];
    try {
      // 一個指令可能拆在兩段裡，所以先接起來。
      pieces = streams.flatMap((stream) => [this.read(context.lookup(stream)) ?? [], [10]]);
    } catch {
      // 看不懂的內容一個位元組都不動，只在前後加上圖層。
      const [before, after] = this.cover(node, 0, 0);
      node.set(name('Contents'), context.obj([save(before), ...streams, save(after)] as PDFRef[]));
      return true;
    }
    const { bytes, changed, complete, missing, open } = await this.content(joinBytes(pieces), node.Resources(), 'gray');
    if (complete) {
      if (changed) node.set(name('Contents'), save(bytes));
      return false;
    }
    const [before, after] = this.cover(node, missing, open);
    node.set(name('Contents'), save(joinBytes([before, bytes, after])));
    return true;
  }

  /** 最上面蓋一層「只留亮度」的白色；看的時候和列印時都沒有顏色，下面的文字還是能選取。回傳要放在內容前後的指令。 */
  private cover(node: PDFPage['node'], missing: number, open: number): [before: Uint8Array, after: Uint8Array] {
    const { context } = this;
    const resources = node.Resources()?.clone(context) ?? context.obj({});
    const states = resources.lookup(name('ExtGState'));
    const list = states instanceof PDFDict ? states.clone(context) : context.obj({});
    list.set(name('OnlyLight'), context.obj({ Type: 'ExtGState', BM: 'Color', ca: 1, SMask: 'None', AIS: false }));
    resources.set(name('ExtGState'), list);
    node.set(RESOURCES, resources);
    const { x, y, width, height } = node.MediaBox().asRectangle();
    const text = (value: string) => new TextEncoder().encode(value);
    return [
      text('q\n'.repeat(missing + 1)),
      text(`\n${'Q\n'.repeat(open + 1)}q /OnlyLight gs 1 g ${[x, y, width, height].map(formatNumber).join(' ')} re f Q\n`),
    ];
  }
}

/** 整份 PDF 變成灰階；文字、向量圖與連結都還在。 */
export async function grayPdf(file: File, onProgress: (done: number, total: number) => void): Promise<{ buffer: ArrayBuffer; pageCount: number; gray: PdfGrayResult }> {
  const gray: PdfGrayResult = { changed: false, covered: 0, notes: 0 };
  const saved = await editPdf(file, async (document, pages) => {
    const writer = new GrayWriter(document.context);
    for (const [index, page] of pages.entries()) {
      onProgress(index, pages.length);
      const { covered, notes } = await writer.page(page);
      gray.covered += Number(covered);
      gray.notes += Number(notes);
    }
    writer.styles();
    gray.changed = writer.changed;
    // 換下來的彩色內容不能留在檔案裡。
    dropUnreachable(document);
    onProgress(pages.length, pages.length);
  });
  return { ...saved, gray };
}
