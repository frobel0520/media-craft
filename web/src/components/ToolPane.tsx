import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { featureAt, type Feature } from '../lib/features';
import type { Place } from '../lib/modules';

/** 目前是否為畫面上的工具；切走的工具不接收拖放與貼上。 */
export const ToolActive = createContext(true);

/** 從首頁或搜尋進入工具時，要直接切到的模式與已經選好的檔案。每次進入都是新的物件。 */
export interface ToolEntry {
  mode?: string;
  /** 使用者選的功能，用來決定標題與說明。 */
  feature?: Feature;
  /** 工具裡要先展開的那一組設定。 */
  part?: string;
  /** 加入後會清掉，換模式時才不會重複加入。 */
  files?: File[];
}

/** 沒有指定功能，但這個模式只做一件事時（例如 #pdf/number），就當成選了那個功能。 */
export function entryFor(place: Place | Feature, files?: File[]): ToolEntry {
  const feature = 'title' in place ? place : featureAt(place);
  return { mode: place.mode, part: feature?.part, feature, files };
}

export const CurrentEntry = createContext<ToolEntry | undefined>(undefined);

/** 從工具裡換到另一個功能，效果和在首頁點它一樣。 */
export const OpenFeature = createContext<(feature: Feature) => void>(() => {});

/**
 * 進入工具時切到指定的模式；處理中先不切，等處理完。
 * 在繪製時就切好，而不是等畫面更新後，選檔區才會是新模式的那一個。
 */
export function useEntryMode<T extends string>(modes: ReadonlyArray<{ id: T }>, busy: boolean, openMode: (mode: T, entry: ToolEntry) => void): void {
  const entry = useContext(CurrentEntry);
  const [handled, setHandled] = useState<ToolEntry>();
  if (!entry || entry === handled || busy) return;
  setHandled(entry);
  const mode = modes.find(({ id }) => id === entry.mode)?.id;
  if (mode) openMode(mode, entry);
}

/** 切換工具時只隱藏不移除，選好的檔案、設定與結果切回來還在。 */
export function ToolPane({ active, entry, children }: { active: boolean; entry?: ToolEntry; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) return;
    for (const media of root.current?.querySelectorAll<HTMLMediaElement>('video, audio') ?? []) media.pause();
  }, [active]);
  return (
    <ToolActive value={active}>
      <CurrentEntry value={entry}>
        <div ref={root} className="tool" hidden={!active}>{children}</div>
      </CurrentEntry>
    </ToolActive>
  );
}
