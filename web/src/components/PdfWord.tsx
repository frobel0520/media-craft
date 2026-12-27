import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import type { Block, PdfDocument, Picture, SourcePage, TextRun } from '../lib/pdf-blocks';
import { buildDocx, DOCX_TYPE, picturesOf } from '../lib/docx';
import { readDocument } from '../lib/pdf-document';
import { findParts } from '../lib/pdf-figures';
import { PDF_WORD_MAX_BYTES, PDF_WORD_MAX_PAGES } from '../lib/pdf-limits';
import type { TextLook } from '../lib/pdf-looks';
import { saveFile } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

/** 預覽只排前面這些內容，太長會卡住。 */
const PREVIEW_BLOCKS = 60;

interface Options { pictures: boolean; breaks: boolean }
const START: Options = { pictures: true, breaks: false };
type Urls = ReadonlyMap<string, string>;

/** 改設定會重新排版，同一張圖不用重畫。 */
const keyOf = ({ page, figure: { left, top, right, bottom, labels, only } }: Picture) => [page, left, top, right, bottom, labels, only?.length].join();
const FAMILIES: Record<TextLook['font'], string> = {
  sans: 'Arial, sans-serif', serif: '"Times New Roman", serif', mono: '"Courier New", monospace', kai: 'DFKai-SB, BiauKai, serif',
};
/** 預覽的一點有多長；`--pt` 由外面照紙張寬度算好。 */
const pt = (points: number) => `calc(${Math.round(points * 100) / 100} * var(--pt))`;

const lookOf = (look: TextLook): CSSProperties => ({
  fontSize: pt(look.raised ? look.size * 0.65 : look.size), fontFamily: FAMILIES[look.font], color: look.color, fontWeight: look.bold ? 700 : 400, fontStyle: look.italic ? 'italic' : undefined,
  textDecoration: [look.underline && 'underline', look.strike && 'line-through'].filter(Boolean).join(' ') || undefined, verticalAlign: look.raised ? (look.raised === 'super' ? 'super' : 'sub') : undefined,
});
function Runs({ runs, urls, page }: { runs: readonly TextRun[]; urls: Urls; page?: number }) {
  return runs.map(({ text, look, picture, field }, index) => {
    if (picture) return urls.has(keyOf(picture)) && <img key={index} className="word-page__inline" src={urls.get(keyOf(picture))} alt="" style={{ width: pt(picture.figure.right - picture.figure.left) }} />;
    return <span key={index} style={lookOf(look)}>{field === 'page' && page !== undefined ? page : text}</span>;
  });
}

/** 用定位點隔開的幾段。 */
function splitAtTabs(runs: readonly TextRun[]): TextRun[][] {
  const parts: TextRun[][] = [[]];
  for (const run of runs) {
    run.text.split('\t').forEach((text, index) => {
      if (index) parts.push([]);
      parts.at(-1)!.push({ ...run, text });
    });
  }
  return parts;
}
const edge = (rule: { color: string; width: number } | undefined) => rule && `${pt(rule.width)} solid ${rule.color}`;

function BlockView({ block, urls }: { block: Block; urls: Urls }) {
  const placed: CSSProperties = { marginTop: pt(block.before), marginLeft: pt(block.indent) };
  if (block.kind === 'text') {
    const { shade, rules, behind, runs, bullet, first, pitch, align, level } = block;
    // 編號後面也有定位點，和項目符號一樣放在外面。
    const number = !bullet && first < 0 && runs[0]!.text.endsWith('\t');
    const mark = number ? runs[0]!.text.trimEnd() : bullet;
    const rest = number ? runs.slice(1) : runs;
    const parts = splitAtTabs(rest);
    const stops = parts.length > 1 && parts.length - 1 <= block.stops.length ? block.stops.slice(0, parts.length - 1) : [];
    const starts = [block.indent, ...stops.map(({ at }) => at)];
    const columns = starts.slice(1).map((at, index) => (stops[index]!.right ? '1fr' : pt(Math.max(0, at - starts[index]!))));
    const style: CSSProperties = {
      ...placed, lineHeight: pt(pitch), textAlign: align === 'both' ? 'justify' : align, borderTop: edge(rules.top), borderBottom: edge(rules.bottom),
      ...(!mark && { textIndent: pt(first) }), ...(stops.length && { display: 'grid', gridTemplateColumns: [...columns, stops.at(-1)!.right ? 'auto' : '1fr'].join(' ') }), ...(shade && { background: shade.color, padding: `${pt(shade.top)} ${pt(shade.right)} ${pt(shade.top)} ${pt(shade.left)}`, marginLeft: pt(block.indent - shade.left), marginRight: pt(shade.inset - shade.right), borderLeft: edge(shade.accent) }),
    };
    return (
      <p style={style} data-level={level || undefined}>
        {behind.map((picture, at) => urls.has(keyOf(picture)) && <img key={at} className="word-page__behind" src={urls.get(keyOf(picture))} alt="" style={{ left: pt(picture.x - block.indent), top: pt(picture.y), width: pt(picture.figure.right - picture.figure.left) }} />)}
        {mark && <span className="word-page__mark" style={{ left: pt(first), ...lookOf({ ...runs[0]!.look, underline: false }) }}>{mark}</span>}
        {stops.length ? parts.map((part, at) => <span key={at} className={stops[at]?.dots ? 'word-page__dots' : undefined}><Runs runs={part} urls={urls} /></span>) : <Runs runs={rest} urls={urls} />}
      </p>
    );
  }
  if (block.kind === 'picture' || block.kind === 'cover') {
    const { left, right } = block.figure;
    const url = urls.get(keyOf(block));
    if (!url) return null;
    if (block.kind === 'cover') return <img className="word-page__cover" src={url} alt="" />;
    return <p style={{ ...placed, textAlign: block.align === 'both' ? 'left' : block.align }}><img src={url} alt="" style={{ width: pt(right - left) }} /></p>;
  }
  if (block.kind === 'columns') {
    return (
      <div className="word-page__columns" style={{ ...placed, minHeight: pt(block.height) }}>
        {block.cells.map(({ width, blocks, shade, pad, below, accent }, index) => (
          <div key={index} style={{ width: pt(width), background: shade ?? undefined, padding: `0 ${pt(pad)} ${pt(below)}`, borderLeft: edge(accent) }}>
            {blocks.map((each, at) => <BlockView key={at} block={each} urls={urls} />)}
          </div>
        ))}
      </div>
    );
  }
  const { cells, merges, widths, borders, line, heights } = block;
  const hidden = new Set(merges.flatMap(({ row, column, rows, columns }) => Array.from({ length: rows * columns - 1 }, (_, index) => `${row + Math.floor((index + 1) / columns)},${column + ((index + 1) % columns)}`)));
  return (
    <table className={`word-page__table word-page__table--${borders}`} style={{ ...placed, width: pt(widths.reduce((sum, width) => sum + width, 0)), '--line': line } as CSSProperties}>
      <colgroup>{widths.map((width, index) => <col key={index} style={{ width: pt(width) }} />)}</colgroup>
      <tbody>
        {cells.slice(0, 40).map((row, at) => (
          <tr key={at} style={{ height: pt(heights[at]!) }}>
            {row.map(({ runs, align, shade }, column) => {
              if (hidden.has(`${at},${column}`)) return null;
              const merge = merges.find((each) => each.row === at && each.column === column);
              return <td key={column} colSpan={merge?.columns} rowSpan={merge?.rows} style={{ textAlign: align === 'both' ? 'left' : align, background: shade ?? undefined }}><Runs runs={runs} urls={urls} /></td>;
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 用同一份內容排出來的樣子；換行與分頁還是以 Word 為準。 */
function WordPreview({ document: { sections, header, footer, floats, firstNumber, bareFirst }, blocks, urls }: { document: PdfDocument; blocks: readonly Block[]; urls: Urls }) {
  const { size, margin } = sections[0]!;
  return (
    <div className="word-page__frame" role="region" aria-label="Word 內容預覽" tabIndex={0}>
      <div className="word-page" style={{ '--width': size.width, '--height': size.height, padding: `${pt(margin.top)} ${pt(margin.right)} ${pt(margin.bottom)} ${pt(margin.left)}` } as CSSProperties}>
        {!bareFirst && floats.map((picture, at) => urls.has(keyOf(picture)) && <img key={at} className="word-page__behind" src={urls.get(keyOf(picture))} alt="" style={{ left: pt(picture.figure.left), top: pt(picture.figure.top), width: pt(picture.figure.right - picture.figure.left) }} />)}
        {!bareFirst && header.length > 0 && <div className="word-page__header" style={{ top: pt(margin.top * 0.45), left: pt(margin.left), right: pt(margin.right) }}>{header.map((block, at) => <BlockView key={at} block={block} urls={urls} />)}</div>}
        {blocks.map((block, at) => <BlockView key={at} block={block} urls={urls} />)}
        {!bareFirst && footer.length > 0 && <div className="word-page__footer" style={{ bottom: pt(margin.bottom * 0.4), left: pt(margin.left), right: pt(margin.right) }}>{footer.map(({ runs, align }, at) => <p key={at} style={{ textAlign: align === 'both' ? 'left' : align }}><Runs runs={runs} urls={urls} page={firstNumber} /></p>)}</div>}
      </div>
    </div>
  );
}

/** 第一種紙張大小的前面幾段；遇到換頁就停，預覽看起來才像一頁。 */
function firstBlocks({ sections }: PdfDocument): Block[] {
  const blocks = sections[0]?.blocks ?? [];
  const next = blocks.findIndex(({ newPage }, index) => index > 0 && newPage);
  return blocks.slice(0, Math.min(PREVIEW_BLOCKS, next < 0 ? Infinity : next));
}

/** 把 PDF 的文字、表格與圖片排成可以修改的 Word 檔。 */
export function PdfWord() {
  const { source, loading, status: opened, error, openFile, setError, touch } = usePdfEditor({ fontNames: true });
  const [options, setOptions] = useState(START);
  const [pages, setPages] = useState<SourcePage[] | null>(null);
  const [made, setMade] = useState<PdfDocument | null>(null);
  const [urls, setUrls] = useState<Urls>(new Map());
  const [progress, setProgress] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState('');
  const work = useRef<AbortController | null>(null);
  /** 畫過的圖，下載時直接用。 */
  const drawn = useRef(new Map<string, Blob>());
  const shown = useRef<string[]>([]);
  const release = () => shown.current.splice(0).forEach((url) => URL.revokeObjectURL(url));
  useEffect(() => () => {
    work.current?.abort();
    release();
  }, []);

  async function draw({ preview }: PdfSource, picture: Picture, signal: AbortSignal): Promise<Blob> {
    const key = keyOf(picture);
    const blob = drawn.current.get(key) ?? await preview.figure(picture.page, picture.figure, signal);
    drawn.current.set(key, blob);
    return blob;
  }
  async function arrange(from: PdfSource, sources: readonly SourcePage[], next: Options, signal: AbortSignal) {
    const document = await readDocument(sources, next, signal);
    const visible: PdfDocument = { ...document, sections: document.sections.slice(0, 1).map((section) => ({ ...section, blocks: firstBlocks(document) })) };
    const found = new Map<string, string>();
    for (const picture of picturesOf(visible)) {
      const url = URL.createObjectURL(await draw(from, picture, signal));
      shown.current.push(url);
      found.set(keyOf(picture), url);
      signal.throwIfAborted();
    }
    setMade(document);
    setUrls(found);
  }
  async function run(task: (signal: AbortSignal) => Promise<void>, failed: string) {
    work.current?.abort();
    const controller = new AbortController();
    work.current = controller;
    setProgress(0);
    setError('');
    try {
      await task(controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorMessage(failure, failed));
    } finally {
      if (work.current === controller) setProgress(null);
    }
  }

  const read = (from: PdfSource) => run(async (signal) => {
    setPages(null);
    setMade(null);
    release();
    drawn.current.clear();
    const { preview } = from;
    if (preview.pageCount > PDF_WORD_MAX_PAGES) throw new Error(`這份 PDF 有 ${preview.pageCount.toLocaleString()} 頁，一次最多轉 ${PDF_WORD_MAX_PAGES} 頁。可以先用「PDF 拆成多份」`);
    const sources: SourcePage[] = [];
    for (let page = 0; page < preview.pageCount; page++) {
      const [content, size, links] = [await preview.marks(page), await preview.size(page), await preview.links(page)];
      signal.throwIfAborted();
      sources.push({ content, size, links, parts: findParts(content, size, page) });
      setProgress(Math.round(((page + 1) / preview.pageCount) * 90));
    }
    await arrange(from, sources, options, signal);
    setPages(sources);
  }, '讀不出內容，檔案可能已損壞');

  function change(patch: Partial<Options>) {
    const next = { ...options, ...patch };
    setOptions(next);
    setNote('');
    touch();
    void run((signal) => arrange(source!, pages!, next, signal), '無法重新排版，請重試');
  }

  async function download() {
    setSaving(true);
    setNote('');
    await run(async (signal) => {
      const wanted = picturesOf(made!);
      const pictures = [];
      for (const [index, picture] of wanted.entries()) {
        pictures.push({ ...picture, blob: await draw(source!, picture, signal) });
        setProgress(Math.round(((index + 1) / wanted.length) * 95));
      }
      const blob = await buildDocx(made!, pictures);
      signal.throwIfAborted();
      saveFile(new File([blob], source!.file.name.replace(/(\.pdf)?$/i, '.docx'), { type: DOCX_TYPE }));
      setNote('已下載 Word 檔');
    }, '無法產生 Word 檔，請減少頁數再試');
    setSaving(false);
  }

  const busy = loading || saving || progress !== null;
  const count = source?.preview.pageCount ?? 0;
  const lost = made?.asPicture.length ?? 0;
  const hasText = pages?.some(({ content }) => content.letters.some(({ text }) => text.trim())) ?? true;
  const blocks = made ? firstBlocks(made) : [];
  const status = loading ? '正在讀取 PDF…'
    : saving ? '正在產生 Word 檔…'
    : progress !== null ? (pages ? '正在重新排版…' : `正在整理版面，共 ${count.toLocaleString()} 頁`)
    : note || (made ? `共 ${count.toLocaleString()} 頁，可以下載` : opened);

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF"
        limits={`最大 100 MB、${PDF_WORD_MAX_PAGES} 頁；掃描檔會變成圖片，不能改字`} maxBytes={PDF_WORD_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${count} 頁）` : undefined}
        onFiles={([file]) => void openFile(file, (preview) => {
          setNote('');
          void read({ file: file!, preview });
        })} />
      <section className="panel" aria-label="Word 的內容" aria-busy={progress !== null} hidden={!made}>
        {made && (
          <>
            {!hasText && <p className="alert alert--note">這份 PDF 沒有文字，可能是掃描或拍照做成的。Word 裡每一頁會是一張圖片，不能改字。</p>}
            {lost > 0 && <p className="alert alert--note">{lost === count ? '這份 PDF ' : `有 ${lost} 頁`}沒有記下每個字是什麼，讀出來會是符號，所以改放整頁的圖片，不能改字。</p>}
            {made.oversized.length > 0 && <p className="alert alert--note">{made.oversized.length === count ? '這份 PDF 的紙張' : `有 ${made.oversized.length} 頁的紙張`}超過 Word 的上限（55.9 公分），會縮小後放整頁的圖片，不能改字。</p>}
            {source?.preview.hasForm && <p className="alert alert--note">這份 PDF 有表單欄位，填在欄位裡的內容不會放進 Word。要保留的話，先用「PDF 固定表單與註解」。</p>}
            {blocks.length > 0 && <WordPreview document={made} blocks={blocks} urls={urls} />}
            <p className="muted">預覽是開頭的內容。段落、表格與圖片會照原本的順序排，字型與換行的位置可能和 PDF 不同；左右兩欄的文章會接成一欄。</p>
            <Fold title="其他調整" value={[options.pictures ? '保留圖片' : '只要文字與表格', options.breaks ? '照原本的頁分頁' : '自動分頁'].join('、')}>
              <label className="checkbox-row">
                <input type="checkbox" checked={options.pictures} disabled={busy} onChange={(event) => change({ pictures: event.currentTarget.checked })} />
                保留照片、圖表與背景
              </label>
              <label className="checkbox-row">
                <input type="checkbox" checked={options.breaks} disabled={busy} onChange={(event) => change({ breaks: event.currentTarget.checked })} />
                PDF 的每一頁都從新的一頁開始
              </label>
            </Fold>
          </>
        )}
      </section>
      {source || loading ? (
        <ActionBar error={error} progress={progress} status={status}>
          <button type="button" className="btn btn--primary" disabled={busy || !made} onClick={() => void download()}>下載 Word</button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
