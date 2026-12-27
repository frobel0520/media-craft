import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildWasmUrl } from './wasm-url';

describe('buildWasmUrl', () => {
  it('changes the URL when the core content changes so a year-long cache cannot serve the old core', () => {
    const before = buildWasmUrl('/', 'https://example.com/', 'aaa111');
    const after = buildWasmUrl('/', 'https://example.com/', 'bbb222');
    expect(before).toBe('https://example.com/wasm/media_wasm.wasm?v=aaa111');
    expect(after).not.toBe(before);
  });

  it('gives the video file its own address', () => {
    expect(buildWasmUrl('/', 'https://example.com/', 'abc', 'media_video.wasm')).toBe('https://example.com/wasm/media_video.wasm?v=abc');
  });

  it('keeps relative base paths next to the current page', () => {
    expect(buildWasmUrl('./', 'https://example.com/tools/index.html', 'abc'))
      .toBe('https://example.com/tools/wasm/media_wasm.wasm?v=abc');
  });

  it('is the only place that spells out the core path, so no tool can skip the version and break offline use', () => {
    const src = join(import.meta.dirname, '..');
    const offenders = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.endsWith('vite-env.d.ts'))
      .filter((file) => readFileSync(join(src, file), 'utf8').match(/media_(wasm|video)\.wasm/));
    expect(offenders).toEqual([join('lib', 'wasm-url.ts')]);
  });
});
