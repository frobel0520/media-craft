import { featureAt, FEATURES, type Feature } from './features';
import { MODULES, type Place } from './modules';

/** 舊的寫法：`#pdf/export` 是工具與模式。以前加的書籤與分享出去的連結都要能用。 */
function placeFromHash(hash: string): Place | null {
  const [id, mode] = hash.replace(/^#/, '').split('/');
  const tool = MODULES.find((module) => module.id === id)?.id;
  return tool ? { tool, ...(mode && { mode }) } : null;
}

/** 網址要打開什麼；認不得的一律回首頁。 */
export function placeAt({ pathname, hash }: Pick<URL, 'pathname' | 'hash'>): Place | Feature | null {
  const place = placeFromHash(hash);
  if (place) return featureAt(place) ?? place;
  const slug = pathname.split('/').at(-1);
  return FEATURES.find((feature) => feature.slug === slug) ?? null;
}

/**
 * 每個功能有自己的網址（`/crop-image`），可以加書籤、分享或重新整理。
 * 從側欄打開、還沒選功能的工具沒有專屬頁面，用 `/#pdf`。都是相對網址，放在子目錄也能用。
 */
export function addressOf(place: Place | Feature | null): string {
  if (!place) return './';
  const feature = 'slug' in place ? place : featureAt(place);
  return feature ? `./${feature.slug}` : `./#${place.tool}${place.mode ? `/${place.mode}` : ''}`;
}
