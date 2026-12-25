import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { moveItem } from '../lib/move-item';

interface SortableCardsProps<T extends { id: number }> {
  items: T[];
  label: string;
  /** 量詞，例如「頁」、「張」。 */
  unit: string;
  disabled: boolean;
  nameOf: (item: T) => string;
  renderThumbnail: (item: T) => ReactNode;
  renderDetails: (item: T, position: number) => ReactNode;
  /** 移動與刪除以外的按鈕，一或兩個。 */
  renderActions?: (item: T, position: number) => ReactNode;
  /** 接在「已刪除第 1 頁」後面的說明。 */
  removedHint?: string;
  onChange: (items: T[], message: string) => void;
}

/** 可以調整順序的縮圖卡片：拖曳縮圖、按鈕或輸入位置都能移動。 */
export function SortableCards<T extends { id: number }>({
  items, label, unit, disabled, nameOf, renderThumbnail, renderDetails, renderActions, removedHint = '', onChange,
}: SortableCardsProps<T>) {
  /** 頁面會從輸出的 PDF 消失，圖片只是從清單拿掉。 */
  const remove = unit === '頁' ? '刪除' : '移除';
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
  }, [items]);

  function move(id: number, to: number, control?: string) {
    const next = moveItem(items, id, to);
    if (next === items) return;
    if (control) refocus.current = { id, control };
    onChange(next, `已移到第 ${next.findIndex((item) => item.id === id) + 1} ${unit}`);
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
    const index = items.findIndex((item) => String(item.id) === card.dataset.page);
    setGap(index + (event.clientX > box.left + box.width / 2 ? 1 : 0));
  }

  function onDrop(event: DragEvent) {
    if (dragged === null) return;
    event.preventDefault();
    if (gap !== null) {
      const from = items.findIndex((item) => item.id === dragged);
      move(dragged, gap > from ? gap - 1 : gap);
    }
    endDrag();
  }

  return (
    <ol ref={list} className="pdf-pages" aria-label={label} onDragOver={onDragOver} onDrop={onDrop}>
      {items.map((item, index) => {
        const position = index + 1;
        const mark = gap === index ? 'pdf-page--before' : gap === items.length && position === items.length ? 'pdf-page--after' : '';
        return (
          <li key={item.id} data-page={item.id} className={`pdf-page ${mark} ${dragged === item.id ? 'pdf-page--dragged' : ''}`}>
            <div className="pdf-page__thumb" draggable={!disabled} onDragEnd={endDrag}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', nameOf(item));
                setDragged(item.id);
              }}>
              {renderThumbnail(item)}
            </div>
            <button type="button" className="pdf-page__remove" data-control="remove" disabled={disabled} title={remove} aria-label={`${remove}第 ${position} ${unit}`}
              onClick={() => {
                const neighbour = items[index + 1] ?? items[index - 1];
                if (neighbour) refocus.current = { id: neighbour.id, control: 'remove' };
                onChange(items.filter(({ id }) => id !== item.id), `已${remove}第 ${position} ${unit}${removedHint}`);
              }}>✕</button>
            {items.length > 1 && (
              <div className="pdf-page__order">
                <button type="button" className="btn btn--secondary" data-control="earlier" disabled={disabled || index === 0}
                  aria-label={`把第 ${position} ${unit}往前移`} onClick={() => move(item.id, index - 1, 'earlier')}>←</button>
                <PositionField label={`第 ${position} ${unit}要移到第幾${unit}`} position={position} max={items.length} disabled={disabled}
                  onMove={(to) => move(item.id, to - 1, 'position')} />
                <button type="button" className="btn btn--secondary" data-control="later" disabled={disabled || position === items.length}
                  aria-label={`把第 ${position} ${unit}往後移`} onClick={() => move(item.id, index + 1, 'later')}>→</button>
              </div>
            )}
            <div className="pdf-page__details">{renderDetails(item, position)}</div>
            {renderActions && <div className="pdf-page__actions">{renderActions(item, position)}</div>}
          </li>
        );
      })}
    </ol>
  );
}

/** 依檔名排序，數字照大小排：第 2 張在第 10 張前面。 */
export const sortByName = <T extends { file: File }>(items: readonly T[]): T[] =>
  [...items].sort((a, b) => a.file.name.localeCompare(b.file.name, 'zh-Hant', { numeric: true }));

/** 清單上方的數量、排序與清空。 */
export function ListTools({ count, disabled, onSort, onClear, children }: {
  count: string; disabled: boolean; onSort?: () => void; onClear: () => void; children?: ReactNode;
}) {
  return (
    <div className="list-tools">
      <strong>{count}</strong>
      {children}
      {onSort && <button type="button" className="btn btn--secondary" disabled={disabled} onClick={onSort}>依檔名排序</button>}
      <button type="button" className="btn btn--ghost" disabled={disabled} onClick={onClear}>清空</button>
    </div>
  );
}

/** 按 Enter 或離開欄位才移動，輸入兩位數時卡片不會先跑掉。 */
function PositionField({ label, position, max, disabled, onMove }: {
  label: string; position: number; max: number; disabled: boolean; onMove: (to: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  function commit() {
    const to = Math.round(Number(draft));
    if (draft?.trim() && Number.isFinite(to)) onMove(Math.min(max, Math.max(1, to)));
    setDraft(null);
  }
  return (
    <input className="field__input" type="text" inputMode="numeric" enterKeyHint="done" autoComplete="off"
      data-control="position" disabled={disabled} aria-label={label} value={draft ?? position}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => { if (draft !== null) commit(); }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit();
        if (event.key === 'Escape') setDraft(null);
      }} />
  );
}

/** 捲到附近才畫的縮圖。`load` 在輪到時如果已經捲走，應該回傳 null。 */
export function LazyThumbnail({ name, turn = 0, blank = false, load }: {
  name: string; turn?: number; /** 只要這張圖的形狀，內容塗白。 */ blank?: boolean; load: (isWanted: () => boolean) => Promise<string | null>;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(load);
  latest.current = load;

  // 上百張也不會一次全部解碼。
  useEffect(() => {
    let visible = false;
    let done = false;
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (!visible || done) return;
      latest.current(() => visible && !done).then(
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
    <span ref={box} className={`pdf-page__sheet ${blank ? 'pdf-page__sheet--blank' : ''}`} style={{ transform: `rotate(${turn}deg)` }}>
      {url && <img src={url} alt={`${name}的縮圖`} draggable={false} />}
      {failed && <span>無法顯示縮圖</span>}
    </span>
  );
}
