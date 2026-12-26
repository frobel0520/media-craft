import { expect, it } from 'vitest';
import { fromHex, guessKey, keyMath, keyPixels, toHex, type KeySettings, type Rgb } from './chroma-key';

const GREEN: Rgb = [26, 176, 64];
const BLUE: Rgb = [20, 64, 204];
const settings = (change: Partial<KeySettings> = {}): KeySettings => ({ color: GREEN, strength: 20, softness: 85, spill: 100, ...change });

function picture(width: number, height: number, colorAt: (x: number, y: number) => Rgb) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels.set([...colorAt(x, y), 255], (y * width + x) * 4);
  return pixels;
}
/** 整張同一個顏色時，去背後的結果。 */
function keyed(color: Rgb, change?: Partial<KeySettings>) {
  const pixels = picture(5, 5, () => color);
  keyPixels(pixels, 5, keyMath(settings(change)));
  return [...pixels.subarray(48, 52)];
}

it('removes the screen, also where it is a little darker', () => {
  expect(keyed(GREEN)[3]).toBe(0);
  expect(keyed([22, 150, 54])[3]).toBe(0);
  expect(keyed([13, 88, 32], { strength: 20 })[3]).toBeGreaterThan(0);
  expect(keyed([13, 88, 32], { strength: 60 })[3]).toBe(0);
  expect(keyed(BLUE, { color: BLUE })[3]).toBe(0);
});

it('keeps skin, hair and clothes exactly as they were', () => {
  const colors: Rgb[] = [[214, 177, 140], [92, 60, 44], [20, 20, 22], [250, 250, 250], [220, 190, 40], [170, 30, 30], [60, 90, 160]];
  for (const color of colors) expect(keyed(color)).toEqual([...color, 255]);
});

it('takes the screen out of half transparent edges', () => {
  const half = GREEN.map((part, index) => (part + [200, 60, 60][index]!) / 2) as unknown as Rgb;
  // 左邊是布幕，中間一欄混了一半，右邊是紅色的衣服。
  const pixels = picture(7, 5, (x) => (x < 3 ? GREEN : x === 3 ? half : [200, 60, 60]));
  keyPixels(pixels, 7, keyMath(settings()));
  const at = (x: number) => [...pixels.subarray((14 + x) * 4, (14 + x) * 4 + 4)];
  expect(at(0)[3]).toBe(0);
  const [red, green, , alpha] = at(3);
  expect(alpha).toBeGreaterThan(40);
  expect(alpha).toBeLessThan(230);
  expect(green).toBeLessThan(red!);
  expect(at(6)).toEqual([200, 60, 60, 255]);
});

it('takes green light off the person only when asked to', () => {
  const lit: Rgb = [150, 185, 155];
  const [red, green, blue] = keyed(lit, { strength: 10, softness: 0 });
  expect(green! - (red! + blue!) / 2).toBeLessThan(185 - (150 + 155) / 2);
  expect(keyed(lit, { strength: 10, softness: 0, spill: 0 })).toEqual([...lit, 255]);
});

it('finds the colour of the screen, and how even the light is', () => {
  const person = (x: number, y: number) => x > 12 && x < 28 && y > 6;
  const even = guessKey(picture(40, 30, (x, y) => (person(x, y) ? [214, 177, 140] : GREEN)), 40, 30)!;
  expect(even.color).toEqual(GREEN);
  const dark = guessKey(picture(40, 30, (x, y) => (person(x, y) ? [214, 177, 140] : (GREEN.map((part) => part * (1 - x / 80)) as unknown as Rgb))), 40, 30)!;
  expect(dark.strength).toBeGreaterThan(even.strength);
  expect(guessKey(picture(40, 30, () => BLUE), 40, 30)!.color).toEqual(BLUE);
});

it('says so when nothing looks like a screen', () => {
  expect(guessKey(picture(40, 30, () => [120, 118, 122]), 40, 30)).toBeNull();
  expect(guessKey(picture(40, 30, () => [200, 60, 40]), 40, 30)).toBeNull();
  // 只有角落一點綠色，例如盆栽。
  expect(guessKey(picture(40, 30, (x, y) => (x < 5 && y < 5 ? GREEN : [200, 200, 200])), 40, 30)).toBeNull();
});

it('reads and writes colours the way the colour field does', () => {
  expect(toHex(GREEN)).toBe('#1ab040');
  expect(fromHex('#1ab040')).toEqual(GREEN);
});
