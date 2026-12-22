import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { measureGzipSize } from './gzip-size';
import { DEFAULT_SVG_SETTINGS, SVG_DECIMAL_CHOICES, encodeSvgFlags } from './svg-settings';

describe('encodeSvgFlags', () => {
  it('matches the bit layout read by clean_svg_wasm', () => {
    expect(encodeSvgFlags(DEFAULT_SVG_SETTINGS)).toBe(1);
    expect(encodeSvgFlags({ collapseWhitespace: false, dropRootSize: true, dropDescriptions: true, decimals: null })).toBe(6);
    expect(encodeSvgFlags({ ...DEFAULT_SVG_SETTINGS, decimals: 0 })).toBe(0x101);
    expect(encodeSvgFlags({ ...DEFAULT_SVG_SETTINGS, decimals: 3 })).toBe(0x401);
  });

  it('gives every precision choice its own value', () => {
    const flags = SVG_DECIMAL_CHOICES.map(({ value }) => encodeSvgFlags({ ...DEFAULT_SVG_SETTINGS, decimals: value }));
    expect(new Set(flags).size).toBe(SVG_DECIMAL_CHOICES.length);
  });
});

describe('measureGzipSize', () => {
  it('reports the size of a real gzip stream', async () => {
    const source = new TextEncoder().encode('<path d="M0 0h1v1z"/>'.repeat(200));
    const size = await measureGzipSize(source.slice().buffer);
    const chunks = await new Response(new Response(source).body!.pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    expect(size).toBe(chunks.byteLength);
    expect(gunzipSync(new Uint8Array(chunks)).byteLength).toBe(source.byteLength);
    expect(size!).toBeLessThan(source.byteLength / 10);
  });
});
