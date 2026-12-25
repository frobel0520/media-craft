import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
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
