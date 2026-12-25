// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { FEATURES } from '../src/lib/features';
import { describeFeature, featureList, featurePage, sitemap } from './plugin';

const index = readFileSync('index.html', 'utf8');

it('gives each feature a page with its own title, description and address', () => {
  for (const feature of FEATURES) {
    const page = new DOMParser().parseFromString(featurePage(index, feature), 'text/html');
    const url = `https://media-craft.pages.dev/${feature.slug}`;
    const meta = (selector: string) => page.querySelector(selector)?.getAttribute('content');
    expect(page.title).toBe(`${feature.title} · media-craft`);
    expect(meta('meta[name="description"]')).toBe(describeFeature(feature));
    expect(meta('meta[property="og:title"]')).toBe(page.title);
    expect(meta('meta[property="og:description"]')).toBe(describeFeature(feature));
    expect(meta('meta[property="og:url"]')).toBe(url);
    expect(page.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(url);
    expect(JSON.parse(page.querySelector('script[type="application/ld+json"]')!.textContent!)).toMatchObject({ name: feature.title, url, description: describeFeature(feature) });
    // 安全設定與程式要和首頁一樣。
    expect(meta('meta[http-equiv="Content-Security-Policy"]')).toContain("connect-src 'self'");
    expect(page.querySelector('script[type="module"]')?.getAttribute('src')).toBe('/src/main.tsx');
  }
});

it('stops the build when the home page no longer has the text to replace', () => {
  expect(() => featurePage(index.replace(/<title>.*<\/title>/, ''), FEATURES[0]!)).toThrow('title');
});

it('lists every feature for search engines and assistants', () => {
  const urls = [...sitemap().matchAll(/<loc>(.*?)<\/loc>/g)].map(([, url]) => url);
  expect(urls).toEqual(['https://media-craft.pages.dev/', 'https://media-craft.pages.dev/privacy/', ...FEATURES.map(({ slug }) => `https://media-craft.pages.dev/${slug}`)]);
  for (const { title, slug } of FEATURES) expect(featureList()).toContain(`- [${title}](https://media-craft.pages.dev/${slug})：`);
});
