import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';
import { CATEGORIES } from '../src/lib/catalog';
import { FEATURES, type Feature } from '../src/lib/features';

const SITE = 'https://media-craft.pages.dev/';

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const describeFeature = ({ title, desc }: Feature) => `${title}：${desc}。免費、不用註冊，檔案在你的裝置上處理，不會上傳。`;

function replaceOnce(html: string, from: string | RegExp, to: string): string {
  const found = typeof from === 'string' ? html.split(from).length - 1 : [...html.matchAll(new RegExp(from, 'g'))].length;
  if (found !== 1) throw new Error(`index.html 裡應該剛好有一個 ${from}，實際有 ${found} 個`);
  return html.replace(from, () => to);
}

/**
 * 功能自己的頁面：內容和首頁一樣，只有標題、說明與網址不同。
 * 程式執行後會照網址打開功能；搜尋引擎與通訊軟體的預覽不一定執行程式，所以要寫在檔案裡。
 */
export function featurePage(index: string, feature: Feature): string {
  const title = escapeHtml(`${feature.title} · media-craft`);
  const description = escapeHtml(describeFeature(feature));
  const url = SITE + feature.slug;
  const changes: ReadonlyArray<[RegExp, string]> = [
    [/<title>[^<]*<\/title>/, `<title>${title}</title>`],
    [/<meta\s+name="description"\s+content="[^"]*"\s*\/>/, `<meta name="description" content="${description}" />`],
    [/<link rel="canonical" href="[^"]*" \/>/, `<link rel="canonical" href="${url}" />`],
    [/<meta property="og:title" content="[^"]*" \/>/, `<meta property="og:title" content="${title}" />`],
    [/<meta property="og:description" content="[^"]*" \/>/, `<meta property="og:description" content="${description}" />`],
    [/<meta property="og:url" content="[^"]*" \/>/, `<meta property="og:url" content="${url}" />`],
    [/"name": "[^"]*"/, `"name": ${JSON.stringify(feature.title)}`],
    [/"url": "[^"]*"/, `"url": "${url}"`],
    [/"description": "[^"]*"/, `"description": ${JSON.stringify(describeFeature(feature))}`],
  ];
  return changes.reduce((html, [from, to]) => replaceOnce(html, from, to), index);
}

export const sitemap = () => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${['', 'privacy/', ...FEATURES.map(({ slug }) => slug)].map((path) => `  <url><loc>${SITE}${path}</loc></url>`).join('\n')}
</urlset>
`;

/** 接在 `public/llms.txt` 後面的功能清單。 */
export const featureList = () => CATEGORIES.map(({ title, sections }) => `
## ${title}

${sections.flatMap(({ features }) => features).map((feature) => `- [${feature.title}](${SITE}${feature.slug})：${feature.desc}`).join('\n')}
`).join('');

export function featurePagesPlugin(): Plugin {
  let outDir = '';
  return {
    name: 'media-craft-feature-pages',
    apply: 'build',
    configResolved(config) {
      outDir = join(config.root, config.build.outDir);
    },
    // 要在離線清單（closeBundle）之前寫好。
    writeBundle() {
      const index = readFileSync(join(outDir, 'index.html'), 'utf8');
      for (const feature of FEATURES) writeFileSync(join(outDir, `${feature.slug}.html`), featurePage(index, feature));
      writeFileSync(join(outDir, 'sitemap.xml'), sitemap());
      const about = join(outDir, 'llms.txt');
      writeFileSync(about, readFileSync(about, 'utf8') + featureList());
    },
  };
}
