import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { collectRuntimePackages, renderNotices } from './third-party-notices.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

it('published notices match the installed runtime packages', () => {
  expect(read('../public/licenses/npm-packages.txt')).toBe(renderNotices());
});

it('covers every direct dependency and leaves out development-only packages', () => {
  const names = collectRuntimePackages(JSON.parse(read('../package-lock.json'))).map(({ name }) => name);
  const manifest = JSON.parse(read('../package.json'));
  expect(names).toEqual(expect.arrayContaining(Object.keys(manifest.dependencies)));
  for (const name of Object.keys(manifest.devDependencies)) expect(names).not.toContain(name);
});

it('tells people where to get the source of MPL packages', () => {
  const { version } = JSON.parse(read('../package-lock.json')).packages['node_modules/mediabunny'];
  expect(renderNotices()).toContain(`https://www.npmjs.com/package/mediabunny/v/${version}`);
});
