import { describe, expect, it } from 'vitest';
import { buildWasmUrl } from './wasm-url';

describe('buildWasmUrl', () => {
  it('changes the URL when the core content changes so a year-long cache cannot serve the old core', () => {
    const before = buildWasmUrl('/', 'https://example.com/', 'aaa111');
    const after = buildWasmUrl('/', 'https://example.com/', 'bbb222');
    expect(before).toBe('https://example.com/wasm/media_wasm.wasm?v=aaa111');
    expect(after).not.toBe(before);
  });

  it('keeps relative base paths next to the current page', () => {
    expect(buildWasmUrl('./', 'https://example.com/tools/index.html', 'abc'))
      .toBe('https://example.com/tools/wasm/media_wasm.wasm?v=abc');
  });
});
