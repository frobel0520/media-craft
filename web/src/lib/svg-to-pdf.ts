import { errorMessage } from './error-message';
import type { PdfImageSize } from './pdf-limits';
import type { RawPicture } from './pdf-picture';
import { parseSvg } from './rasterize-svg';
import { multiply, rectPath } from './svg-path';
import { expandUses, MAX_ELEMENTS, moveNodes, placeImage, readScene, type FramedImage, type ReadColor, type SceneNode } from './svg-scene';
import { outlineText, pageLetters, paintEffect } from './svg-text';
import type { Drawing, HiddenText } from './svg-pdf';
import { MediaWasmEngine } from './wasm-client';

export interface SvgDrawing extends Drawing {
  title: string;
  /** 沒辦法照原樣轉的東西；`picture` 是改成圖片的特效。 */
  missing: Set<string>;
}

/** 特效太多時，每個都要重畫整張圖，會很久。 */
const MAX_EFFECTS = 300;

/** 隔離的空白文件：樣式不會和這個網站互相影響，也不能執行程式。 */
async function openBench(width: number, height: number): Promise<HTMLIFrameElement> {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  // `vw`、`vh` 這類單位以這個框的大小計算。
  frame.style.cssText = `position:fixed;left:-${Math.ceil(width) + 99}px;top:0;width:${width}px;height:${height}px;border:0;opacity:0;pointer-events:none`;
  await new Promise<void>((resolve, reject) => {
    frame.onload = () => resolve();
    frame.onerror = () => reject(new Error('瀏覽器無法開啟空白頁'));
    frame.srcdoc = '<!doctype html><title>SVG</title><body>';
    document.body.append(frame);
  });
  return frame;
}

/** 用瀏覽器認得的寫法讀顏色：畫一點，再讀回來。 */
function colorReader(): ReadColor {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const known = new Map<string, ReturnType<ReadColor>>();
  return (value) => {
    const found = known.get(value);
    if (found !== undefined) return found;
    let color: ReturnType<ReadColor> = null;
    const plain = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/.exec(value);
    if (plain) color = { rgb: [Number(plain[1]) / 255, Number(plain[2]) / 255, Number(plain[3]) / 255], alpha: plain[4] === undefined ? 1 : Number(plain[4]) };
    else if (context && CSS.supports('color', value)) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      color = { rgb: [r! / 255, g! / 255, b! / 255], alpha: a! / 255 };
    }
    known.set(value, color);
    return color;
  };
}

/** 動畫只取一開始的樣子。 */
const ANIMATIONS = 'animate,animateTransform,animateMotion,animateColor,set,script';

export interface ReadOptions { readPicture: (file: File) => Promise<RawPicture>; /** 圖片裡又嵌了 SVG，第幾層。 */ depth?: number; onProgress?: (percent: number) => void; signal?: AbortSignal }

/** 讀一個 SVG，變成可以畫進 PDF 的內容。 */
export async function readSvg(source: string, { readPicture, depth = 0, onProgress, signal }: ReadOptions): Promise<SvgDrawing> {
  const { parsed, width, height } = parseSvg(source);
  parsed.documentElement.setAttribute('width', String(width));
  parsed.documentElement.setAttribute('height', String(height));
  for (const element of [...parsed.querySelectorAll(ANIMATIONS)]) element.remove();
  if (parsed.getElementsByTagName('*').length > MAX_ELEMENTS) throw new Error(`這個 SVG 超過 ${MAX_ELEMENTS / 10_000} 萬個圖形，無法轉換`);
  const ids = new Map<string, Element>();
  const index = (root: Element) => { for (const element of [root, ...root.querySelectorAll('[id]')]) if (element.id && !ids.has(element.id)) ids.set(element.id, element); };
  index(parsed.documentElement);
  const find = (id: string) => ids.get(id) ?? null;
  const uses = expandUses(parsed.documentElement, find, { width, height });

  const bench = await openBench(width, height);
  try {
    const inside = bench.contentDocument!;
    const root = inside.adoptNode(parsed.documentElement) as unknown as SVGSVGElement;
    // 展開之後有些元素換了新的。
    ids.clear();
    index(root);
    const still = inside.createElement('style');
    // 單獨打開時，最外層的 SVG 不會自己裁切。
    still.textContent = '*{animation:none!important;transition:none!important}:where(body>svg){overflow:visible}';
    const measuring = inside.createElementNS('http://www.w3.org/2000/svg', 'svg');
    inside.head.append(still);
    inside.body.append(root, measuring);
    const view = bench.contentWindow!;
    // `rem` 以最外層的字級計算，單獨打開時最外層就是這個 SVG。
    inside.documentElement.style.fontSize = view.getComputedStyle(root).fontSize;
    inside.body.style.fontSize = '16px';
    const styles = new Map<Element, CSSStyleDeclaration>();
    const styleOf = (element: Element) => {
      let style = styles.get(element);
      if (!style) styles.set(element, style = view.getComputedStyle(element));
      return style;
    };
    const scene = readScene({ root, uses, size: { width, height }, find, styleOf, readColor: colorReader(), languages: navigator.languages });
    const total = scene.texts.length + scene.effects.length || 1;
    let done = 0;
    let rested = performance.now();
    const step = async () => {
      onProgress?.((100 * done++) / total);
      if (performance.now() - rested < 40) return;
      await new Promise((resolve) => { setTimeout(resolve); });
      signal?.throwIfAborted();
      rested = performance.now();
    };
    const missing = scene.missing;
    if (scene.effects.length > MAX_EFFECTS) throw new Error(`這個 SVG 用了 ${scene.effects.length} 個特效，太多了，無法轉換。可以改用「圖片轉檔」存成 PNG，再轉成 PDF`);
    const words: HiddenText[] = [];
    for (const { element, into } of scene.effects) {
      await step();
      try {
        const painted = await paintEffect(root, element, { width, height });
        if (painted) into.push(painted);
        if (painted?.kind === 'image') missing.add('picture');
        if (element.localName === 'foreignObject') words.push(...pageLetters(root, element));
      } catch { missing.add(element.localName === 'foreignObject' ? '嵌入的網頁內容' : '部分特效'); }
    }
    const fontFaces = [...root.querySelectorAll('style')].flatMap(({ textContent }) => (textContent ?? '').match(/@font-face\s*\{[^}]*\}/g) ?? []).join('\n');
    for (const job of scene.texts) {
      await step();
      try {
        for (const word of await outlineText(job, { bench: measuring, styleOf, find, fontFaces })) words.push(word);
      } catch { missing.add('部分文字'); }
    }
    const pictures = await loadPictures(scene.nodes, readPicture, missing, async (text) => {
      if (depth > 3) throw new Error('層數太多');
      return readSvg(text, { readPicture, depth: depth + 1, signal });
    }, words);
    signal?.throwIfAborted();
    return { width, height, nodes: scene.nodes, pictures, words, missing, title: root.querySelector(':scope > title')?.textContent?.trim() ?? '' };
  } finally {
    bench.remove();
  }
}

/** 圖片其實是 SVG 時，回傳內容；`.svgz` 先解壓縮。 */
async function readSvgImage(bytes: Blob): Promise<string | null> {
  const head = new Uint8Array(await bytes.slice(0, 2).arrayBuffer());
  const zipped = head[0] === 0x1f && head[1] === 0x8b;
  if (!zipped && !/svg/.test(bytes.type) && !/^\s*<(\?xml|svg|!)/.test(await bytes.slice(0, 200).text())) return null;
  return zipped ? new Response(bytes.stream().pipeThrough(new DecompressionStream('gzip'))).text() : bytes.text();
}

/** 解碼用到的圖片，並算好放在哪裡。 */
async function loadPictures(nodes: SceneNode[], readPicture: ReadOptions['readPicture'], missing: Set<string>, readInner: (text: string) => Promise<SvgDrawing>, words: HiddenText[]): Promise<Map<Blob, RawPicture>> {
  const pictures = new Map<Blob, RawPicture>();
  const visit = async (list: SceneNode[]) => {
    for (const [index, node] of list.entries()) {
      if (node.kind === 'group') {
        await visit(node.nodes);
        if (node.mask) await visit(node.mask.nodes);
      } else if (node.kind === 'path') {
        for (const paint of [node.fill, node.stroke?.paint]) if (paint && 'tile' in paint) await visit(paint.tile.nodes);
      } else {
        try {
          const text = 'frame' in node ? await readSvgImage(node.bytes) : null;
          if (text) {
            const inner = await readInner(text);
            const placed = placeImage(node as FramedImage, inner);
            const by = placed && multiply(placed.matrix, [1 / inner.width, 0, 0, 1 / inner.height, 0, 0]);
            const edge = { path: rectPath(0, 0, inner.width, inner.height), matrix: by ?? node.matrix, rule: 'nonzero' as const, clips: [] };
            list[index] = { kind: 'group', nodes: by ? moveNodes(inner.nodes, by) : [], opacity: 1, blend: '', isolate: true, clips: placed ? [{ parts: [edge] }, ...placed.clips] : [] };
            for (const [bytes, picture] of inner.pictures) pictures.set(bytes, picture);
            if (by) for (const word of inner.words) words.push({ ...word, matrix: multiply(by, word.matrix) });
            for (const note of inner.missing) missing.add(note);
            continue;
          }
          const picture = await readPicture(new File([node.bytes], 'image', { type: node.bytes.type }));
          pictures.set(node.bytes, picture);
          if (!('frame' in node)) continue;
          const turned = picture.orientation >= 5;
          const placed = placeImage(node as FramedImage, turned ? { width: picture.height, height: picture.width } : picture);
          list[index] = { kind: 'group', nodes: placed ? [{ kind: 'image', bytes: node.bytes, matrix: placed.matrix }] : [], opacity: 1, blend: '', isolate: false, clips: placed?.clips ?? [] };
        } catch { missing.add('讀不出來的圖片'); }
      }
    }
  };
  await visit(nodes);
  return pictures;
}

/** 每個 SVG 一頁。 */
export async function makeSvgPdf(drawings: readonly SvgDrawing[], paper: PdfImageSize, fileName: string): Promise<File> {
  const [{ PDFDocument, PDFHexString, PDFName }, { SvgWriter }, { picturePage }] = await Promise.all([import('pdf-lib'), import('./svg-pdf'), import('./pdf-picture')]);
  const document = await PDFDocument.create({ updateMetadata: false });
  const writer = new SvgWriter(document);
  for (const drawing of drawings) {
    const { page, box } = picturePage(drawing.width, drawing.height, paper);
    // PDF 的一頁最長 200 吋。
    const scale = Math.min(1, 14_400 / Math.max(page.width, page.height));
    writer.drawOn(document.addPage([page.width * scale, page.height * scale]), drawing, { x: box.x * scale, y: box.y * scale, width: box.width * scale, height: box.height * scale });
  }
  const [only] = drawings;
  if (drawings.length === 1 && only!.title) document.context.trailerInfo.Info = document.context.register(document.context.obj({ [PDFName.of('Title').decodeText()]: PDFHexString.fromText(only!.title) }));
  const bytes = await document.save({ addDefaultPage: false, objectsPerTick: Infinity });
  return new File([new Uint8Array(bytes)], fileName, { type: 'application/pdf' });
}

interface ConvertOptions extends Pick<ReadOptions, 'onProgress' | 'signal'> { paper: PdfImageSize; wasmUrl: string }

/** 一個 SVG 檔做成一頁的 PDF。`missing` 用 `describeMissing` 說明給使用者看。 */
export async function convertSvg(file: File, { paper, wasmUrl, ...options }: ConvertOptions): Promise<{ file: File; missing: Set<string> }> {
  try {
    const { readPicture } = await import('./pdf-picture');
    let engine: Promise<MediaWasmEngine> | undefined;
    const drawing = await readSvg(await file.text(), {
      ...options,
      readPicture: async (picture) => {
        // JPEG 會原封不動放進 PDF，先拿掉拍攝地點等資訊。
        const jpeg = new Uint8Array(await picture.slice(0, 1).arrayBuffer())[0] === 0xff;
        const opened = jpeg ? await (engine ??= MediaWasmEngine.load(wasmUrl)) : null;
        return readPicture(picture, (bytes) => (opened ? opened.stripMetadata(bytes) : bytes));
      },
    });
    return { file: await makeSvgPdf([drawing], paper, file.name.replace(/(\.svg)?$/i, '.pdf')), missing: drawing.missing };
  } catch (error) {
    options.signal?.throwIfAborted();
    throw new Error(`${file.name}：${errorMessage(error, '無法轉換這個 SVG')}`);
  }
}

/** 沒有照原樣轉的地方，寫成給使用者看的說明。 */
export function describeMissing(missing: ReadonlySet<string>): string {
  const lost = [...missing].filter((one) => one !== 'picture');
  return [
    missing.has('picture') ? '陰影、模糊這類特效 PDF 沒有，那幾個地方改成 300 DPI 的圖片。' : '',
    lost.length ? `這些沒有轉進去：${lost.join('、')}。` : '',
  ].join('');
}
