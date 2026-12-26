import { describe, expect, it } from 'vitest';
import type { FileMoment } from './file-moment';
import { compareSharpness, findLinks, groupPhotos, suggestDropped, type AlbumPhoto } from './photo-groups';
import { lookAt, SIDE } from './photo-match';

/** 每個 `scene` 是不同的格子圖；`move` 讓鏡頭移動幾格。 */
function pixels(scene: number, move: number): Float32Array {
  const values = new Float32Array(SIDE * SIDE * 4);
  for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
    const [column, row] = [Math.floor((x + move + 40) / 11), Math.floor((y + 40) / 11)];
    const wave = Math.sin(column * 12.9898 + row * 78.233 + scene * 37.719) * 43758.5453;
    const value = (wave - Math.floor(wave)) * 255;
    values.fill(value, (y * SIDE + x) * 4, (y * SIDE + x) * 4 + 3);
  }
  return values;
}

let id = 0;
const at = (second: number, from: FileMoment['from'] = 'taken'): FileMoment => ({ from, date: new Date(2026, 4, 1, 10, 0, second) });
function photo(name: string, scene: number, { move = 0, moment = at(0, 'file'), content = name, width = 4000, sharp = 10 } = {}): AlbumPhoto {
  return { id: ++id, file: new File([content], name), moment, look: lookAt(pixels(scene, move), width, width * 0.75), sharp };
}
const names = (photos: readonly AlbumPhoto[]) => photos.map(({ file }) => file.name);
async function arrange(photos: AlbumPhoto[]) {
  const groups = groupPhotos(photos, await findLinks(photos, 0));
  return { groups, dropped: (oneEach = false) => names(photos.filter((one) => suggestDropped(groups, oneEach).has(one.id))) };
}

describe('groupPhotos', () => {
  it('tells identical files, resized copies and similar shots apart', async () => {
    const { groups, dropped } = await arrange([
      photo('連拍1.jpg', 3, { moment: at(1), sharp: 12 }), photo('單獨.jpg', 4), photo('原檔.jpg', 1, { content: 'same' }), photo('大.jpg', 2, { width: 4000 }),
      photo('連拍2.jpg', 3, { move: 5, moment: at(2), sharp: 20 }), photo('原檔 (1).jpg', 1, { content: 'same' }), photo('小.jpg', 2, { width: 1000 }),
    ]);
    expect(groups.map(({ kind, shots }) => [kind, ...shots.map(names)])).toEqual([
      ['same', ['大.jpg', '小.jpg']], ['exact', ['原檔.jpg', '原檔 (1).jpg']], ['similar', ['連拍1.jpg'], ['連拍2.jpg']],
    ]);
    expect(dropped()).toEqual(['原檔 (1).jpg', '小.jpg']);
    expect(dropped(true)).toEqual(['連拍1.jpg', '原檔 (1).jpg', '小.jpg']);
    const { clearest, blurry } = compareSharpness(groups[2]!);
    expect([clearest?.file.name, names(blurry)]).toEqual(['連拍2.jpg', ['連拍1.jpg']]);
  });

  it('keeps the original with its shooting time when the sizes are equal', async () => {
    const { dropped } = await arrange([photo('傳來的很大.jpg', 1, { content: 'x'.repeat(50) }), photo('IMG_0001.jpg', 1, { moment: at(5) })]);
    expect(dropped()).toEqual(['傳來的很大.jpg']);
  });

  it.each(['a (1).jpg', 'a - 複製.jpg', 'a copy.jpg', 'a 的副本.jpg'])('prefers the original name over %s', async (name) => {
    expect((await arrange([photo(name, 1, { content: 'x' }), photo('很長很長的原本檔名_2026.jpg', 1, { content: 'x' })])).dropped()).toEqual([name]);
  });

  it('never calls two shots taken at different times the same picture', async () => {
    const { groups, dropped } = await arrange([photo('a.jpg', 1, { moment: at(1) }), photo('b.jpg', 1, { moment: at(3) })]);
    expect(groups.map(({ kind }) => kind)).toEqual(['similar']);
    expect(dropped()).toEqual([]);
    expect(compareSharpness(groups[0]!)).toEqual({ clearest: null, blurry: [] });
  });

  it('keeps one copy of every shot in a burst that also has resized copies', async () => {
    const { groups, dropped } = await arrange([
      photo('1.jpg', 1, { moment: at(1) }), photo('1小.jpg', 1, { width: 800 }), photo('2.jpg', 1, { move: 5, moment: at(2) }), photo('2小.jpg', 1, { move: 5, width: 800 }),
    ]);
    expect(groups.map(({ shots }) => shots.map(names))).toEqual([[['1.jpg', '1小.jpg'], ['2.jpg', '2小.jpg']]]);
    expect(dropped()).toEqual(['1小.jpg', '2小.jpg']);
  });

  it('finds identical files even when they are one plain colour', async () => {
    const plain = (name: string): AlbumPhoto => ({ ...photo(name, 1, { content: 'white' }), look: lookAt(new Array(SIDE * SIDE * 4).fill(255), 10, 10) });
    expect((await arrange([plain('a.png'), plain('b.png')])).groups.map(({ kind }) => kind)).toEqual(['exact']);
  });

  it('only compares the new photos with the rest, and stops when cancelled', async () => {
    const photos = [photo('a.jpg', 1), photo('b.jpg', 1), photo('c.jpg', 1)];
    const links = await findLinks(photos, 2);
    expect(links.map(({ a, b }) => [a, b])).toEqual([[photos[0]!.id, photos[2]!.id], [photos[1]!.id, photos[2]!.id]]);
    const many = Array.from({ length: 200 }, (_, index) => photo(`${index}.jpg`, 1, { move: 2 * (index % 2) }));
    await expect(findLinks(many, 0, { signal: AbortSignal.abort() })).rejects.toThrow();
  });
});
