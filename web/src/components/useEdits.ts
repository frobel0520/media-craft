import { useRef, useState } from 'react';

const MAX_UNDO = 50;

/** 圖片上一筆一筆的編輯，可以復原與重做。`draft` 是正在拖曳的那一筆，放開後才算數。 */
export function useEdits<T extends { id: number }>() {
  const [items, setItems] = useState<readonly T[]>([]);
  const [past, setPast] = useState<ReadonlyArray<readonly T[]>>([]);
  const [future, setFuture] = useState<ReadonlyArray<readonly T[]>>([]);
  const [draft, setDraft] = useState<T | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const nextId = useRef(0);
  /** 連續調整同一項時只記一次，復原才不用按很多下。 */
  const lastChange = useRef('');

  const shown = !draft ? items
    : items.some(({ id }) => id === draft.id) ? items.map((item) => (item.id === draft.id ? draft : item)) : [...items, draft];

  function commit(next: readonly T[], change = '') {
    if (!change || change !== lastChange.current) setPast([...past, items].slice(-MAX_UNDO));
    lastChange.current = change;
    setItems(next);
    setFuture([]);
  }

  function step(back: boolean) {
    const [from, to] = back ? [past, future] : [future, past];
    const next = from.at(-1);
    if (!next) return;
    lastChange.current = '';
    (back ? setPast : setFuture)(from.slice(0, -1));
    (back ? setFuture : setPast)([...to, items]);
    setItems(next);
  }

  function load(start: readonly T[]) {
    setItems(start);
    setPast([]);
    setFuture([]);
    setSelected(null);
  }

  return {
    items, shown, draft, setDraft, commit,
    current: shown.find(({ id }) => id === selected),
    newId: () => ++nextId.current,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    undo: () => step(true),
    redo: () => step(false),
    select(id: number | null) {
      lastChange.current = '';
      setSelected(id);
    },
    /** `change` 相同的連續修改，一次就能復原。 */
    replace: (next: T, change: string) => commit(items.map((item) => (item.id === next.id ? next : item)), `${change}${next.id}`),
    remove(id: number) {
      commit(items.filter((item) => item.id !== id));
      setSelected(null);
    },
    clear() {
      commit([]);
      setSelected(null);
    },
    /** 換一張圖片，連復原紀錄一起清掉。 */
    reset: () => load([]),
    /** 放進檔案裡原本就有的。 */
    load,
  };
}
