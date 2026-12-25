import { expect, it } from 'vitest';
import { addressOf, placeAt } from './address';
import { FEATURES } from './features';
import { MODULES } from './modules';

const at = (path: string) => placeAt(new URL(path, 'https://example.com/'));
const opened = (path: string) => {
  const place = at(path);
  return place && 'title' in place ? place.title : place;
};

it('gives every feature its own address', () => {
  expect(new Set(FEATURES.map(({ slug }) => slug)).size).toBe(FEATURES.length);
  for (const feature of FEATURES) {
    expect(feature.slug).toMatch(/^[a-z]+(-[a-z0-9]+)*$/);
    expect(at(addressOf(feature))).toBe(feature);
  }
});

it('opens a tool without a chosen feature from the hash', () => {
  for (const { id } of MODULES) {
    const place = at(addressOf({ tool: id }))!;
    expect(place.tool).toBe(id);
  }
  expect(opened('/#pdf')).toEqual({ tool: 'pdf' });
  expect(addressOf({ tool: 'video', mode: 'edit' })).toBe('./#video/edit');
});

it('keeps old links working and moves them to the new address', () => {
  expect(opened('/#pdf/export')).toBe('PDF 轉圖片');
  expect(opened('/#svg')).toBe('清理與壓縮 SVG');
  expect(addressOf({ tool: 'svg' })).toBe('./optimize-svg');
  // 工具裡的說明連結接在目前的網址後面，以 # 為準。
  expect(opened('/photo-info#pdf')).toEqual({ tool: 'pdf' });
});

it('works under a folder and falls back to the home page', () => {
  expect(opened('/tools/merge-pdf')).toBe('合併 PDF');
  for (const path of ['/', '/?from=x', '/unknown', '/#constructor', '/constructor']) expect(at(path)).toBeNull();
  expect(addressOf(null)).toBe('./');
});
