import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { arrange, CATEGORIES, COMMON_FEATURES } from './catalog';
import { FEATURES, featuresFor } from './features';

const titlesIn = (category: string) => CATEGORIES.find(({ title }) => title === category)!.sections.flatMap(({ features }) => features.map(({ title }) => title));

it('puts every feature somewhere, and never twice in one category', () => {
  const placed = new Set(CATEGORIES.flatMap(({ title }) => titlesIn(title)));
  expect(FEATURES.map(({ title }) => title).filter((title) => !placed.has(title))).toEqual([]);
  for (const { title } of CATEGORIES) expect(new Set(titlesIn(title)).size).toBe(titlesIn(title).length);
});

it('keeps lists short enough to scan', () => {
  for (const { sections } of CATEGORIES) {
    for (const { title, features } of sections) expect([title, features.length >= 2 && features.length <= 8]).toEqual([title, true]);
  }
  expect(COMMON_FEATURES).toHaveLength(12);
});

it('lists conversions under both kinds of file', () => {
  for (const [title, ...categories] of [['圖片轉 PDF', '圖片', 'PDF'], ['取出影片的聲音', '影片', '音訊'], ['影片轉 GIF', '影片', 'GIF'], ['照片做成影片', '圖片', '影片']]) {
    for (const category of categories) expect(titlesIn(category)).toContain(title);
  }
});

it('arranges what a file can do, each once', () => {
  const possible = featuresFor([new File(['x'], 'a.gif', { type: 'image/gif' })]);
  const sections = arrange(possible);
  expect(sections.flatMap(({ features }) => features)).toHaveLength(possible.length);
  expect(sections.map(({ title }) => title)).toContain('轉成其他檔案');
});

it('lists the same features in the README', () => {
  const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');
  for (const { title, sections } of CATEGORIES) {
    const names = new Set(sections.flatMap(({ features }) => features.map((feature) => feature.title)));
    expect(readme).toContain(`\n| ${title} | ${[...names].join('、')} |\n`);
  }
});
