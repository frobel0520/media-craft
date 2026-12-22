import { describe, expect, it } from 'vitest';
import { MODULES, filterModuleGroups, moduleFromHash } from './modules';

const find = (query: string) => filterModuleGroups(query).flatMap(({ modules }) => modules.map(({ id }) => id));

describe('tool search', () => {
  it('lists every tool once when nothing is typed', () => {
    expect(find('  ')).toEqual(MODULES.map(({ id }) => id));
    expect(new Set(find('')).size).toBe(MODULES.length);
  });

  it.each([
    ['去背', ['cutout']],
    ['MP3', ['audio']],
    ['ｇｉｆ', ['gif', 'gif-maker']],
    ['多張 gif', ['gif-maker']],
    ['照片 浮水印', ['watermark']],
    ['縮小', ['image', 'gif']],
    ['影音', ['video', 'gif', 'gif-maker', 'audio']],
    ['不存在的工具', []],
  ])('finds %j', (query, expected) => expect(find(query)).toEqual(expected));

  it('opens only known tools from the address', () => {
    expect(moduleFromHash('#pdf')).toBe('pdf');
    expect(moduleFromHash('')).toBeNull();
    expect(moduleFromHash('#constructor')).toBeNull();
  });
});
