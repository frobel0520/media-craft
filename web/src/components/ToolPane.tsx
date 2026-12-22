import { createContext, useEffect, useRef, type ReactNode } from 'react';

/** 目前是否為畫面上的工具；切走的工具不接收拖放與貼上。 */
export const ToolActive = createContext(true);

/** 切換工具時只隱藏不移除，選好的檔案、設定與結果切回來還在。 */
export function ToolPane({ active, children }: { active: boolean; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) return;
    for (const media of root.current?.querySelectorAll<HTMLMediaElement>('video, audio') ?? []) media.pause();
  }, [active]);
  return (
    <ToolActive value={active}>
      <div ref={root} className="tool" hidden={!active}>{children}</div>
    </ToolActive>
  );
}
