import { useState, type ReactNode } from 'react';
import type { PdfPreview } from '../lib/pdf-preview';
import { formatPdfPages, parsePdfPages } from '../lib/pdf-range';
import { LazyThumbnail } from './SortableCards';

const firstPages = (count: number, max: number) => Array.from({ length: Math.min(count, max) }, (_, page) => page);

export type PagePick = ReturnType<typeof usePagePick>;

/** 選了哪幾頁；點縮圖和輸入頁碼改的是同一份。`onChange` 在選取改變時清掉舊的結果。 */
export function usePagePick(pageCount: number, max: number, onChange: () => void) {
  /** 由小到大。 */
  const [selected, setSelected] = useState<number[]>([]);
  /** 正在輸入的頁碼；沒有在輸入時顯示 `selected`。 */
  const [draft, setDraft] = useState<string | null>(null);

  let error = '';
  if (draft) {
    try {
      parsePdfPages(draft, pageCount, max);
    } catch (failure) {
      error = (failure as Error).message;
    }
  }

  function select(pages: number[]) {
    setSelected([...pages].sort((a, b) => a - b));
    onChange();
  }

  return {
    selected, error, pageCount,
    text: draft ?? formatPdfPages(selected),
    everything: selected.length > 0 && selected.length === Math.min(pageCount, max),
    /** 換了檔案；`all` 是一開始就全選，頁數要用新檔案的。 */
    start(count: number, all: boolean) {
      setDraft(null);
      select(all ? firstPages(count, max) : []);
    },
    selectAll(all: boolean) {
      setDraft(null);
      select(all ? firstPages(pageCount, max) : []);
    },
    /** 超過上限時不選，回傳 false。 */
    toggle(page: number): boolean {
      setDraft(null);
      if (selected.includes(page)) select(selected.filter((item) => item !== page));
      else if (selected.length < max) select([...selected, page]);
      else return false;
      return true;
    },
    type(text: string) {
      setDraft(text);
      if (!text.trim()) return select([]);
      try {
        select(parsePdfPages(text, pageCount, max));
      } catch {
        // 還沒輸入完；欄位下方會說明格式。
        onChange();
      }
    },
    finishTyping() {
      if (!error) setDraft(null);
    },
  };
}

export function PageRangeField({ label, pick, disabled }: { label: string; pick: PagePick; disabled: boolean }) {
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      <input className="field__input" value={pick.text} placeholder="例如 1,3-5" maxLength={4096} autoComplete="off"
        disabled={disabled} aria-invalid={Boolean(pick.error)} onChange={(event) => pick.type(event.currentTarget.value)} onBlur={pick.finishTyping} />
      <span className="field__hint">{pick.error || '也可以直接點下面的縮圖'}</span>
    </label>
  );
}

export function PagePickTools({ pick, disabled }: { pick: PagePick; disabled: boolean }) {
  return (
    <div className="list-tools">
      <strong>已選 {pick.selected.length}／{pick.pageCount} 頁</strong>
      <button type="button" className="btn btn--secondary" disabled={disabled} onClick={() => pick.selectAll(!pick.everything)}>
        {pick.everything ? '取消全選' : '全選'}
      </button>
    </div>
  );
}

interface PagePickGridProps {
  name: string;
  preview: PdfPreview;
  pick: PagePick;
  disabled: boolean;
  /** 選了的頁會被拿掉，不是留下。 */
  removing?: boolean;
  onFull?: () => void;
  /** 每一頁下面的補充，例如輸出的圖片大小。 */
  details?: (page: number) => ReactNode;
}

/** 每頁一張縮圖，點了就選。換檔案時要換 `key`。 */
export function PagePickGrid({ name, preview, pick, disabled, removing = false, onFull, details }: PagePickGridProps) {
  const chosen = new Set(pick.selected);
  return (
    <ul className={`pdf-pages ${removing ? 'pdf-pages--removing' : ''}`} aria-label="PDF 頁面">
      {Array.from({ length: preview.pageCount }, (_, page) => (
        <li key={page} className={`pdf-page ${chosen.has(page) ? 'pdf-page--picked' : ''}`}>
          <label className="pdf-page__pick">
            <span className="pdf-page__thumb">
              <LazyThumbnail name={`${name} 第 ${page + 1} 頁`} load={(isWanted) => preview.thumbnail(page, isWanted)} />
            </span>
            <span>
              <input type="checkbox" aria-label={removing ? `刪除第 ${page + 1} 頁` : `第 ${page + 1} 頁`} checked={chosen.has(page)} disabled={disabled}
                onChange={() => { if (!pick.toggle(page)) onFull?.(); }} />
              第 {page + 1} 頁
            </span>
          </label>
          {details?.(page)}
        </li>
      ))}
    </ul>
  );
}
