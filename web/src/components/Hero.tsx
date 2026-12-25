import { useContext, useEffect, type ReactNode } from 'react';
import { FEATURES } from '../lib/features';
import { MODULES, type ModuleId } from '../lib/modules';
import { CurrentEntry, ToolActive } from './ToolPane';

/**
 * 工具的標題與說明。從某個功能進來時，標題就是那個功能，說明換成在哪裡操作；
 * 自己換到別的模式後，回到工具原本的名稱。
 */
export function Hero({ tool, mode, action, children }: {
  tool: ModuleId;
  /** 目前的模式，用來判斷是否還在做進來時選的那件事。 */
  mode?: string;
  action?: ReactNode;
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

  const alone = FEATURES.filter((each) => each.tool === tool).length === 1;
  const about = !feature ? children : feature.hint ?? (alone ? children : `${feature.desc}。`);
  return (
    <section className="hero">
      <h1 className="hero__title">{title}</h1>
      <p className="hero__desc">{about}檔案不會離開你的裝置。</p>
      {action}
    </section>
  );
}
