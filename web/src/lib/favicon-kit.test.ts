import { describe, expect, it } from 'vitest';
import { DEFAULT_FAVICON_OPTIONS, buildHtmlSnippet, buildManifest, iconSpecs, normalizePath } from './favicon-kit';

describe('favicon kit', () => {
  it('references exactly the files it generates', () => {
    const options = { ...DEFAULT_FAVICON_OPTIONS, path: 'assets/icons' };
    const text = buildHtmlSnippet(options) + buildManifest(options);
    const referenced = new Set([...text.matchAll(/\/assets\/icons\/([\w.-]+)/g)].map((match) => match[1]));
    const generated = [...iconSpecs(options).map(({ name }) => name), 'site.webmanifest'];
    expect([...referenced].sort()).toEqual(generated.sort());
  });

  it('declares sizes that match the generated images', () => {
    const icons = JSON.parse(buildManifest(DEFAULT_FAVICON_OPTIONS)).icons as Array<{ src: string; sizes: string }>;
    for (const { src, sizes } of icons) {
      const spec = iconSpecs(DEFAULT_FAVICON_OPTIONS).find(({ name }) => src === `/${name}`);
      expect(sizes).toBe(`${spec?.size}x${spec?.size}`);
    }
  });

  it.each([['', '/'], ['/', '/'], ['icons', '/icons/'], ['//a//b/', '/a/b/'], ['a"><script>', '/a%22%3E%3Cscript%3E/']])(
    'normalizes the path %j to %j',
    (input, expected) => expect(normalizePath(input)).toBe(expected),
  );

  it('keeps quotes in the site name as valid JSON and never puts them in HTML', () => {
    const options = { ...DEFAULT_FAVICON_OPTIONS, siteName: '小明的 "店" </script>', background: '"><b>' };
    expect(JSON.parse(buildManifest(options)).name).toBe('小明的 "店" </script>');
    expect(buildHtmlSnippet(options)).not.toContain('<b>');
  });

  it('keeps the Android icon inside the safe area even without padding', () => {
    const specs = iconSpecs({ ...DEFAULT_FAVICON_OPTIONS, padding: 0 });
    expect(specs.find(({ name }) => name === 'apple-touch-icon.png')?.filledContent).toBe(1);
    const maskable = specs.find(({ name }) => name === 'icon-maskable-512.png')?.filledContent ?? 1;
    expect(maskable * Math.SQRT2).toBeLessThanOrEqual(0.8);
  });
});
