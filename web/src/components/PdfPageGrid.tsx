import { insertBlank, turnPages, type PdfPageItem } from '../lib/pdf-page-list';
import { LazyThumbnail, SortableCards } from './SortableCards';

interface PdfPageGridProps {
  pages: PdfPageItem[];
  disabled: boolean;
  /** 已經到頁數上限，不能再加。 */
  full: boolean;
  loadThumbnail: (item: PdfPageItem, isWanted: () => boolean) => Promise<string | null>;
  onChange: (pages: PdfPageItem[], message: string) => void;
}

const nameOf = ({ file, page, blank }: PdfPageItem) => (blank ? '空白頁' : `${file.name} 第 ${page + 1} 頁`);

/** 每一頁一張卡片，可以排序、旋轉、刪除，也能在後面加空白頁。 */
export function PdfPageGrid({ pages, disabled, full, loadThumbnail, onChange }: PdfPageGridProps) {
  const oneFile = new Set(pages.filter(({ blank }) => !blank).map(({ file }) => file)).size < 2;
  return (
    <SortableCards items={pages} label="輸出頁面" unit="頁" disabled={disabled} nameOf={nameOf} removedHint="，可按「復原」" onChange={onChange}
      renderThumbnail={(item) => (
        <LazyThumbnail blank={item.blank} name={nameOf(item)} turn={item.turn} load={(isWanted) => loadThumbnail(item, isWanted)} />
      )}
      renderDetails={(item) => (
        <p className="pdf-page__name" title={nameOf(item)}>
          {item.blank ? <span>空白頁</span> : oneFile ? <span>原本第 {item.page + 1} 頁</span> : <><span>{item.file.name}</span><span>第 {item.page + 1} 頁</span></>}
          {item.turn > 0 && <span>轉 {item.turn}°</span>}
        </p>
      )}
      renderActions={(item, position) => (
        <>
        <button type="button" className="btn btn--secondary" disabled={disabled} aria-label={`第 ${position} 頁向右轉 90 度`}
          onClick={() => onChange(turnPages(pages, item.id), `第 ${position} 頁已向右轉 90 度`)}>旋轉</button>
        <button type="button" className="btn btn--secondary" disabled={disabled || full} aria-label={`在第 ${position} 頁後面加一張空白頁`}
          onClick={() => onChange(insertBlank(pages, item.id), `已在第 ${position} 頁後面加一張空白頁`)}>加空白</button>
        </>
      )} />
  );
}
