import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { FEATURES, featuresFor } from './features';
import { MODULES, SITE_TITLE, hashOf, placeFromHash } from './modules';

it('opens only known tools from the address', () => {
  expect(placeFromHash('#pdf')).toEqual({ tool: 'pdf' });
  expect(placeFromHash('#pdf/export')).toEqual({ tool: 'pdf', mode: 'export' });
  expect(placeFromHash('')).toBeNull();
  expect(placeFromHash('#constructor')).toBeNull();
  for (const { id } of MODULES) expect(placeFromHash(hashOf({ tool: id, mode: 'x' }))).toEqual({ tool: id, mode: 'x' });
});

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
    const place = placeFromHash(url.slice(1))!;
    const names = FEATURES.filter(({ tool, mode }) => tool === place.tool && mode === place.mode).map(({ title }) => title);
    expect([...names, MODULES.find(({ id }) => id === place.tool)!.label]).toContain(name);
  }
  for (const [type, extensions] of Object.entries(manifest.file_handlers[0].accept)) {
    for (const extension of extensions) expect([extension, featuresFor([new File([], `a${extension}`, { type })]).length > 0]).toEqual([extension, true]);
  }
});
