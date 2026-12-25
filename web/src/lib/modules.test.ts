import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { featuresFor } from './features';
import { placeAt } from './address';
import { MODULES, SITE_TITLE } from './modules';

it('uses the same site title everywhere', () => {
  const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  expect(/<title>(.*?)<\/title>/.exec(read('index.html'))![1]).toBe(SITE_TITLE);
  expect(JSON.parse(read('public/site.webmanifest')).name).toBe(SITE_TITLE);
});

it('opens known places and file types from the installed app', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../public/site.webmanifest', import.meta.url), 'utf8')) as {
    shortcuts: { name: string; url: string }[];
    file_handlers: { accept: Record<string, string[]> }[];
  };
  for (const { name, url } of manifest.shortcuts) {
    const place = placeAt(new URL(url, 'https://example.com/'))!;
    expect('title' in place ? place.title : MODULES.find(({ id }) => id === place.tool)!.label).toBe(name);
  }
  for (const [type, extensions] of Object.entries(manifest.file_handlers[0].accept)) {
    for (const extension of extensions) expect([extension, featuresFor([new File([], `a${extension}`, { type })]).length > 0]).toEqual([extension, true]);
  }
});
