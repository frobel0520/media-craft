import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { movePage, turnPages, type PdfPageItem } from '../lib/pdf-page-list';

type LoadThumbnail = (item: PdfPageItem, isWanted: () => boolean) => Promise<string | null>;

interface PdfPageGridProps {
  pages: PdfPageItem[];
  disabled: boolean;
  loadThumbnail: LoadThumbnail;
  onChange: (pages: PdfPageItem[], message: string) => void;
}

const nameOf = ({ file, page }: PdfPageItem) => `${file.name} 第 ${page + 1} 頁`;

/** 每一頁一張卡片：拖曳縮圖、按鈕或輸入頁次都能調整順序。 */
export function PdfPageGrid({ pages, disabled, loadThumbnail, onChange }: PdfPageGridProps) {
  const list = useRef<HTMLOListElement>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  /** 放開後會插在第幾張卡片前面。 */
  const [gap, setGap] = useState<number | null>(null);
  const refocus = useRef<{ id: number; control: string } | null>(null);

  // 卡片換位置時瀏覽器會讓按鈕失去焦點，補回來才能連續操作。
  useLayoutEffect(() => {
    if (!refocus.current) return;
    const { id, control } = refocus.current;
    refocus.current = null;
    const card = list.current?.querySelector(`[data-page="${id}"]`);
    const target = card?.querySelector<HTMLElement>(`[data-control="${control}"]:not(:disabled)`)
      ?? card?.querySelector<HTMLElement>('[data-control="position"]');
    target?.focus();
  }, [pages]);

  function move(id: number, to: number, control?: string) {
    const next = movePage(pages, id, to);
    if (next === pages) return;
    if (control) refocus.current = { id, control };
    onChange(next, `已移到第 ${next.findIndex((item) => item.id === id) + 1} 頁`);
  }

  function endDrag() {
    setDragged(null);
    setGap(null);
  }

  function onDragOver(event: DragEvent) {
    if (dragged === null) return;
    event.preventDefault();
    const card = (event.target as HTMLElement).closest<HTMLElement>('[data-page]');
    if (!card) return;
    const box = card.getBoundingClientRect();
    const index = pages.findIndex((item) => String(item.id) === card.dataset.page);
    setGap(index + (event.clientX > box.left + box.width / 2 ? 1 : 0));
  }

  function onDrop(event: DragEvent) {
    if (dragged === null) return;
    event.preventDefault();
    if (gap !== null) {
      const from = pages.findIndex((item) => item.id === dragged);
      move(dragged, gap > from ? gap - 1 : gap);
    }
    endDrag();
  }

  return (
    <ol ref={list} className="pdf-pages" aria-label="輸出頁面" onDragOver={onDragOver} onDrop={onDrop}>
      {pages.map((item, index) => {
        const position = index + 1;
        const mark = gap === index ? 'pdf-page--before' : gap === pages.length && position === pages.length ? 'pdf-page--after' : '';
        return (
          <li key={item.id} data-page={item.id} className={`pdf-page ${mark} ${dragged === item.id ? 'pdf-page--dragged' : ''}`}>
            <div className="pdf-page__thumb" draggable={!disabled} onDragEnd={endDrag}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', nameOf(item));
                setDragged(item.id);
              }}>
              <PageThumbnail item={item} load={loadThumbnail} />
            </div>
            <div className="pdf-page__label">
              <PositionField position={position} max={pages.length} disabled={disabled}
                onMove={(to) => move(item.id, to - 1, 'position')} />
              <p className="pdf-page__name" title={nameOf(item)}>
                <span>{item.file.name}</span>
                <span>第 {item.page + 1} 頁</span>
                {item.turn > 0 && <span>轉 {item.turn}°</span>}
              </p>
            </div>
            <div className="pdf-page__actions">
              <button type="button" className="btn btn--secondary" data-control="earlier" disabled={disabled || index === 0}
                aria-label={`把第 ${position} 頁往前移`} onClick={() => move(item.id, index - 1, 'earlier')}>←</button>
              <button type="button" className="btn btn--secondary" data-control="later" disabled={disabled || position === pages.length}
                aria-label={`把第 ${position} 頁往後移`} onClick={() => move(item.id, index + 1, 'later')}>→</button>
              <button type="button" className="btn btn--secondary" disabled={disabled} aria-label={`第 ${position} 頁向右轉 90 度`}
                onClick={() => onChange(turnPages(pages, item.id), `第 ${position} 頁已向右轉 90 度`)}>旋轉</button>
              <button type="button" className="btn btn--ghost" disabled={disabled} aria-label={`刪除第 ${position} 頁`}
                onClick={() => {
                  const neighbour = pages[index + 1] ?? pages[index - 1];
                  if (neighbour) refocus.current = { id: neighbour.id, control: 'remove' };
                  onChange(pages.filter(({ id }) => id !== item.id), `已刪除第 ${position} 頁，可按「復原」`);
                }} data-control="remove">刪除</button>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** 按 Enter 或離開欄位才移動，輸入兩位數時卡片不會先跑掉。 */
function PositionField({ position, max, disabled, onMove }: {
  position: number; max: number; disabled: boolean; onMove: (to: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  function commit() {
    const to = Math.round(Number(draft));
    if (draft?.trim() && Number.isFinite(to)) onMove(Math.min(max, Math.max(1, to)));
    setDraft(null);
  }
  return (
    <input className="field__input" type="text" inputMode="numeric" enterKeyHint="done" autoComplete="off"
      data-control="position" disabled={disabled} aria-label={`第 ${position} 頁要移到第幾頁`} value={draft ?? position}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => { if (draft !== null) commit(); }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit();
        if (event.key === 'Escape') setDraft(null);
      }} />
  );
}

export function PageThumbnail({ item, load }: { item: PdfPageItem; load: LoadThumbnail }) {
  const box = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef({ item, load });
  latest.current = { item, load };

  // 捲到附近才畫，上百頁的檔案也不會一次全部解碼。
  useEffect(() => {
    let visible = false;
    let done = false;
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (!visible || done) return;
      latest.current.load(latest.current.item, () => visible && !done).then(
        (next) => { if (next && !done) { done = true; observer.disconnect(); setUrl(next); } },
        () => { if (!done) { done = true; observer.disconnect(); setFailed(true); } },
      );
    }, { rootMargin: '300px' });
    observer.observe(box.current!);
    return () => {
      done = true;
      observer.disconnect();
    };
  }, []);

  return (
    <span ref={box} className="pdf-page__sheet" style={{ transform: `rotate(${item.turn}deg)` }}>
      {url && <img src={url} alt={`${nameOf(item)}的縮圖`} draggable={false} />}
      {failed && <span>無法顯示縮圖</span>}
    </span>
  );
}
