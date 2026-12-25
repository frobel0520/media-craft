import { expect, it } from 'vitest';
import { readMp4Loci, readMp4Note } from './mp4-place';

const box = (kind: string, ...parts: Uint8Array[]) => {
  const body = parts.flatMap((part) => [...part]);
  const bytes = new Uint8Array(8 + body.length);
  new DataView(bytes.buffer).setUint32(0, bytes.length);
  bytes.set([...kind].map((letter) => letter.charCodeAt(0)), 4);
  bytes.set(body, 8);
  return bytes;
};
const note = (text: string) => new Uint8Array([0, text.length, 0x15, 0xc7, ...new TextEncoder().encode(text)]);
const file = (...parts: Uint8Array[]) => new Blob(parts as BlobPart[]);

it('finds the place without reading the pictures', async () => {
  const movie = box('moov', box('mvhd', new Uint8Array(100)), box('udta', box('©mod', note('Phone 9')), box('©xyz', note('+25.0339+121.5645/'))));
  const video = file(box('ftyp', new Uint8Array(12)), box('mdat', new Uint8Array(5000)), movie);
  expect(await readMp4Note(video, '©xyz')).toBe('+25.0339+121.5645/');
  expect(await readMp4Note(video, '©mod')).toBe('Phone 9');
  expect(await readMp4Note(video, '©mak')).toBe('');
});

it('reads long sizes, and gives up on broken files', async () => {
  const long = new Uint8Array(16 + 32);
  new DataView(long.buffer).setUint32(0, 1);
  long.set([...'mdat'].map((letter) => letter.charCodeAt(0)), 4);
  new DataView(long.buffer).setBigUint64(8, 48n);
  expect(await readMp4Note(file(long, box('moov', box('udta', box('©xyz', note('+1+2/'))))), '©xyz')).toBe('+1+2/');
  for (const broken of [new Uint8Array(0), new Uint8Array(5), new Uint8Array([0, 0, 0, 3, 109, 111, 111, 118, 0, 0]), box('moov', new Uint8Array(3)), box('moov', box('udta', box('©xyz')))]) {
    expect(await readMp4Note(file(broken), '©xyz')).toBe('');
  }
});

it('reads the older 3GP way of writing a place', async () => {
  const loci = (name: string) => {
    const place = new DataView(new ArrayBuffer(12));
    place.setInt32(0, Math.round(121.5645 * 65_536));
    place.setInt32(4, Math.round(-25.0339 * 65_536));
    return box('loci', new Uint8Array(6), new TextEncoder().encode(`${name}\0`), new Uint8Array(1), new Uint8Array(place.buffer));
  };
  for (const name of ['', '台北']) {
    const [, latitude, longitude] = (await readMp4Loci(file(box('moov', box('udta', loci(name)))))).match(/^(-[\d.]+)(\+[\d.]+)\/$/)!;
    expect(Number(latitude)).toBeCloseTo(-25.0339, 3);
    expect(Number(longitude)).toBeCloseTo(121.5645, 3);
  }
  expect(await readMp4Loci(file(box('moov', box('udta', box('loci', new Uint8Array(9))))))).toBe('');
});
