import { useContext } from 'react';
import { CATEGORIES } from '../lib/catalog';
import type { Feature } from '../lib/features';
import { OpenFeature } from './ToolPane';

const SECTIONS = CATEGORIES.find(({ title }) => title === 'PDF')!.sections
  .map(({ title, features }) => ({ title, features: features.filter(({ tool }) => tool === 'pdf') }));

/** PDF 能做的事，名稱、分段與順序都和首頁一樣。 */
export function PdfMenu({ current, disabled, onPick }: { current?: Feature; disabled: boolean; onPick: () => void }) {
  const open = useContext(OpenFeature);
  return (
    <nav className="panel tool-menu" aria-label="PDF 能做的事">
      {SECTIONS.map(({ title, features }) => (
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
