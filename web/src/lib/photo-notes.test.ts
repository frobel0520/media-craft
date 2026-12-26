import { readFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import type { InspectReport } from '../types';
import { editPhotoFile, fromField, isLocked, planMoments, printedSize, readPhoto, shiftMoment, suggestWay, toField, type MomentPlan, type PhotoFile } from './photo-notes';
import { MediaWasmEngine } from './wasm-client';

const at = (text: string) => fromField(text)!;
const photo = (name: string, taken: Date | null = null, more: Partial<PhotoFile> = {}) => ({
  id: 0, file: new File(['x'], name, { lastModified: at('2024-02-03T04:05:06').getTime() }), format: 'jpeg' as const, taken, width: 3000, height: 2000, dpi: null, ...more,
});
const PLAN: MomentPlan = { way: 'typed', typed: at('2026-12-31T23:59:59'), spread: true, shift: 0 };
const dates = (photos: ReturnType<typeof photo>[], plan: Partial<MomentPlan>, own: Array<[number, Date | null]> = []) => (
  planMoments(photos.map((each, id) => ({ ...each, id })), { ...PLAN, ...plan }, new Map(own)).map((date) => date && toField(date)));

it('reads and writes the date field, with or without seconds', () => {
  expect(toField(at('2026-12-25T14:03:22'))).toBe('2026-12-25T14:03:22');
  expect(toField(at('1826-01-02T03:04'))).toBe('1826-01-02T03:04:00');
  expect([fromField(''), fromField('2026-12-25'), fromField('2026-02-30T00:00'), fromField('0202-01-02T03:04')]).toEqual([null, null, null, null]);
});

it('gives every photo a date in list order, except where one was typed', () => {
  const photos = [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')];
  expect(dates(photos, {}, [[1, at('2000-01-01T00:00:00')]])).toEqual(['2026-12-31T23:59:59', '2000-01-01T00:00:00', '2027-01-01T00:00:01']);
  expect(dates(photos, { spread: false }, [[2, null]])).toEqual(['2026-12-31T23:59:59', '2026-12-31T23:59:59', null]);
  expect(dates(photos, { typed: null })).toEqual([null, null, null]);
});

it('moves dates earlier or later across months, and leaves out what has no date', () => {
  const photos = [photo('a.jpg', at('2024-03-01T01:30:10')), photo('b.jpg')];
  expect(dates(photos, { way: 'shift', shift: -(24 * 60 + 90) })).toEqual(['2024-02-29T00:00:10', null]);
  expect(dates(photos, { way: 'shift', shift: 0 })).toEqual([null, null]);
  expect(toField(shiftMoment(at('2025-12-31T23:59:59'), 1))).toBe('2026-01-01T00:00:59');
  expect(dates([photo('old.jpg', at('1826-01-01T00:00:00'))], { way: 'shift', shift: -1 })).toEqual([null]);
});

it('takes the date from the name or the file', () => {
  const photos = [photo('IMG_20240229_080509.jpg'), photo('holiday.jpg')];
  expect(dates(photos, { way: 'name' })).toEqual(['2024-02-29T08:05:09', null]);
  expect(dates(photos, { way: 'file' })).toEqual(['2024-02-03T04:05:06', '2024-02-03T04:05:06']);
  expect([suggestWay(photos), suggestWay(photos.slice(0, 1)), suggestWay([photo('IMG_20240229_080509.jpg', at('2020-01-01T00:00'))]), suggestWay([])]).toEqual(['typed', 'name', 'typed', 'typed']);
});

it('knows which files have no place for a date or dpi', () => {
  const heic = photo('a.heic', null, { format: 'heic', dpi: 72 });
  expect([isLocked(heic, 'date'), isLocked(heic, 'dpi'), isLocked(photo('a.jpg'), 'date'), isLocked(photo('a.jpg'), 'dpi')]).toEqual([true, false, false, false]);
  expect([printedSize(3000, 300), printedSize(413, 300)]).toEqual([25.4, 3.5]);
});

it('looks at the whole file when the start does not tell', async () => {
  const seen: number[] = [];
  const inspect = (format: InspectReport['format'], width: number | null) => (bytes: Uint8Array) => {
    seen.push(bytes.length);
    return { format, width, height: width, dpi: 72, dateTime: '2026:12:25 14:03:22' } as InspectReport;
  };
  const file = new File([new Uint8Array(1_500_000)], 'a.jpg');
  expect((await readPhoto(file, inspect('jpeg', 10))).taken).toEqual(at('2026-12-25T14:03:22'));
  await readPhoto(file, inspect('jpeg', null));
  await readPhoto(file, inspect('png', 10));
  expect(seen).toEqual([1_048_576, 1_048_576, 1_500_000, 1_048_576, 1_500_000]);
  await expect(readPhoto(file, inspect('gif', 10))).rejects.toThrow('不能修改這種格式');
});

it('keeps what did not change from the original file', async () => {
  const file = new File(['head-OLD-tail'], 'a.jpg', { type: 'image/jpeg', lastModified: 5 });
  const text = (next: string) => editPhotoFile(file, { dpi: 300 }, () => new TextEncoder().encode(next)).then((made) => made.text());
  for (const next of ['head-NEWER-tail', 'head--tail', 'head-OLD-tail', 'hh', 'head-OLD-tail-tail', '']) expect(await text(next)).toBe(next);
  const made = await editPhotoFile(file, { moment: at('2026-12-25T14:03:22') }, (bytes) => bytes);
  expect([made.name, made.type, made.lastModified]).toEqual(['a.jpg', 'image/jpeg', at('2026-12-25T14:03:22').getTime()]);
  expect((await editPhotoFile(file, { dpi: 300 }, (bytes) => bytes)).lastModified).toBe(5);
});

it('writes both into a real picture and explains what it cannot do', async () => {
  const wasm = await readFile(new URL('../../public/wasm/media_wasm.wasm', import.meta.url));
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(wasm)));
  const engine = await MediaWasmEngine.load('core.wasm');
  vi.unstubAllGlobals();
  const inspect = (bytes: Uint8Array) => engine.inspectImage(bytes);
  const edit: Parameters<typeof editPhotoFile>[2] = (bytes, notes) => engine.editPhoto(bytes, notes);
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg=='), (char) => char.charCodeAt(0));
  const plain = new File([png], 'a.png');
  expect(await readPhoto(plain, inspect)).toMatchObject({ format: 'png', taken: null, dpi: null, width: 1, height: 1 });
  const moment = at('2024-02-29T08:05:09');
  const both = await editPhotoFile(await editPhotoFile(plain, { moment }, edit), { dpi: 300 }, edit);
  expect(await readPhoto(both, inspect)).toMatchObject({ taken: moment, dpi: 300 });
  expect(await readPhoto(await editPhotoFile(both, { dpi: 72 }, edit), inspect)).toMatchObject({ taken: moment, dpi: 72 });
  expect(() => engine.editPhoto(new TextEncoder().encode('GIF89a'), { dpi: 300 })).toThrow('不能修改這種格式');
  expect(() => engine.editPhoto(png.slice(0, 40), { dpi: 300 })).toThrow('檔案可能已損壞，讀不出裡面的紀錄');
});
