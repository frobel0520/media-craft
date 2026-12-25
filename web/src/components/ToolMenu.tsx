import { useContext } from 'react';
import { CATEGORIES } from '../lib/catalog';
import type { Feature } from '../lib/features';
import type { ModuleId } from '../lib/modules';
import { OpenFeature } from './ToolPane';

/** 這個工具能做的事，名稱、分段與順序都和首頁一樣。 */
function sectionsOf(tool: ModuleId) {
  const own = CATEGORIES.map(({ sections }) => sections
    .map(({ title, features }) => ({ title, features: features.filter((feature) => feature.tool === tool) }))
    .filter(({ features }) => features.length > 0));
  // 跨類型的工具會出現在好幾類，用最完整的那一類。
  const size = (sections: (typeof own)[number]) => sections.reduce((sum, { features }) => sum + features.length, 0);
  return own.reduce((best, sections) => (size(sections) > size(best) ? sections : best));
}

/** 功能很多的工具，用來換成另一件事。 */
export function ToolMenu({ tool, current, disabled, onPick }: {
  tool: ModuleId;
  current?: Feature;
  disabled: boolean;
  onPick: () => void;
}) {
  const open = useContext(OpenFeature);
  return (
    <nav className="panel tool-menu" aria-label="這裡能做的事">
      {sectionsOf(tool).map(({ title, features }) => (
        <section key={title} aria-label={title}>
          <h2 className="tool-menu__title">{title}</h2>
          <ul>
            {features.map((feature) => (
              <li key={feature.title}>
                <button type="button" className="tool-menu__item" disabled={disabled} aria-current={feature === current ? 'true' : undefined}
                  onClick={() => {
                    open(feature);
                    onPick();
                  }}>{feature.title}</button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}
