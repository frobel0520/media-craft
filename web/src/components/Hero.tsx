import { useContext, useEffect, useState } from 'react';
import { FEATURES } from '../lib/features';
import { MODULES, type ModuleId } from '../lib/modules';
import { ToolMenu } from './ToolMenu';
import { CurrentEntry, ToolActive } from './ToolPane';

/**
 * 工具的標題與說明。從某個功能進來時，標題就是那個功能，說明換成在哪裡操作；
 * 自己換到別的模式後，回到工具原本的名稱。
 */
export function Hero({ tool, mode, menu, busy = false, children }: {
  tool: ModuleId;
  /** 目前的模式，用來判斷是否還在做進來時選的那件事。 */
  mode?: string;
  /** 功能很多的工具填上按鈕文字，用收起的清單換功能，不用模式切換列。 */
  menu?: string;
  busy?: boolean;
  /** 工具能做什麼，寫成完整的句子。最後會自動接上「檔案不會離開你的裝置」。 */
  children: string;
}) {
  const active = useContext(ToolActive);
  const entry = useContext(CurrentEntry);
  const place = entry?.mode ?? entry?.part;
  const feature = mode === undefined || !place || place === mode ? entry?.feature : undefined;
  const title = feature?.title ?? MODULES.find(({ id }) => id === tool)!.label;
  useEffect(() => {
    if (active) document.title = `${title} · media-craft`;
  }, [active, title]);

  // 沒有指定要做什麼（例如從側欄進來）時先列出來；選好就收起，畫面只留那件事。
  const [menuOpen, setMenuOpen] = useState(!entry?.feature);
  const [seen, setSeen] = useState(entry);
  if (entry !== seen) {
    setSeen(entry);
    setMenuOpen(!entry?.feature);
  }

  const own = FEATURES.filter((each) => each.tool === tool);
  const about = !feature ? children : feature.hint ?? (own.length === 1 ? children : `${feature.desc}。`);
  return (
    <>
      <section className="hero">
        <h1 className="hero__title">{title}</h1>
        <p className="hero__desc">{about}檔案不會離開你的裝置。</p>
        {menu && (
          <button type="button" className="btn btn--secondary" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
            {menuOpen ? '收起' : menu}
          </button>
        )}
      </section>
      {menu && menuOpen && (
        <ToolMenu tool={tool} current={feature ?? own.find((each) => each.mode === mode)} disabled={busy} onPick={() => setMenuOpen(false)} />
      )}
    </>
  );
}
