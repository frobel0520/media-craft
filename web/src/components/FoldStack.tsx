import { cloneElement, type ReactElement } from 'react';
import { Fold, type FoldProps } from './Fold';

type Item = ReactElement<FoldProps> | false | null | undefined;

/**
 * 一長串設定的順序：使用者選的那一組在最前面並展開，其他收成「其他調整」，標題旁列出改過哪些；輸出格式（key 是 output）在最後。
 * 要做的事不在這幾組裡（例如壓縮影片的設定在預覽上方）時，也收成「其他調整」。
 * 沒有指定要做哪一件事時，照順序全部列出來。每一組都要有 key。
 */
export function FoldStack({ part, others, children }: {
  part?: string;
  /** 每一組的簡稱（鍵是那一組的 key），用來說明「其他調整」裡有什麼；還沒改過任何一項時顯示。挑主要的幾組就好。 */
  others: Readonly<Record<string, string>>;
  children: Item[];
}) {
  const folds = children.filter((fold) => !!fold);
  if (!part) return folds;
  const chosen = folds.find(({ key }) => key === part);
  const rest = folds.filter((fold) => fold !== chosen && fold.key !== 'output');
  const names = rest.flatMap(({ key }) => others[key!] ?? []);
  const changed = rest.filter(({ props }) => props.changed).map(({ props }) => props.title);
  return (
    <>
      {chosen && cloneElement(chosen, { open: true })}
      {rest.length > 0 && (
        <Fold title="其他調整" value={changed.length > 0 ? `已改：${changed.join('、')}` : names.join('、')}>
          {rest.map((fold) => cloneElement(fold, { open: false }))}
        </Fold>
      )}
      {folds.filter((fold) => fold !== chosen && fold.key === 'output').map((fold) => cloneElement(fold, { open: false }))}
    </>
  );
}
