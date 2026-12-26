import type { FileMoment } from './file-moment';
import { isSame, LEAST_LIKENESS, likeness, mayMatch, type Look } from './photo-match';

export interface AlbumPhoto {
  id: number;
  file: File;
  moment: FileMoment;
  look: Look;
  /** 有多清楚，同一個場景才能比。 */
  sharp: number;
}

/** 檔案一模一樣、同一張但大小或壓縮不同、很像（例如連拍）。 */
export type LinkKind = 'exact' | 'same' | 'similar';
export interface PhotoLink { a: number; b: number; kind: LinkKind }

export interface PhotoGroup {
  kind: LinkKind;
  /** 每一份是同一張照片的不同檔案，畫質最好的在前面。 */
  shots: AlbumPhoto[][];
}

async function digest(file: File): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** 兩張都有拍攝時間而且不同，就是分開拍的，再像也不是同一張。 */
const isRetake = (a: AlbumPhoto, b: AlbumPhoto) => (
  a.moment.from === 'taken' && b.moment.from === 'taken' && Math.abs(a.moment.date.getTime() - b.moment.date.getTime()) >= 1000);

/** 兩兩比較；`from` 以前的彼此已經比過。每隔一下讓畫面更新。 */
export async function findLinks(
  photos: readonly AlbumPhoto[], from: number, { signal, onProgress }: { signal?: AbortSignal; onProgress?: (percent: number) => void } = {},
): Promise<PhotoLink[]> {
  const links: PhotoLink[] = [];
  const digests = new Map<number, Promise<string>>();
  const digestOf = ({ id, file }: AlbumPhoto) => digests.get(id) ?? digests.set(id, digest(file)).get(id)!;
  const total = (photos.length * (photos.length - 1) - from * (from - 1)) / 2;
  let [done, rested] = [0, performance.now()];
  for (let index = Math.max(1, from); index < photos.length; index++) {
    const b = photos[index]!;
    for (const a of photos.slice(0, index)) {
      if (a.file.size === b.file.size && await digestOf(a) === await digestOf(b)) links.push({ a: a.id, b: b.id, kind: 'exact' });
      else if (mayMatch(a.look, b.look)) {
        if (!isRetake(a, b) && isSame(a.look, b.look)) links.push({ a: a.id, b: b.id, kind: 'same' });
        else if (likeness(a.look, b.look) >= LEAST_LIKENESS) links.push({ a: a.id, b: b.id, kind: 'similar' });
      }
      done++;
      if (performance.now() - rested < 40) continue;
      onProgress?.((100 * done) / total);
      await new Promise((resolve) => { setTimeout(resolve); });
      signal?.throwIfAborted();
      rested = performance.now();
    }
  }
  return links;
}

/** 檔名看得出是複製出來的，例如「照片 (1).jpg」「照片 - 複製.jpg」。 */
const COPIED = /[(（]\d+[)）]|複製|拷貝|副本|\bcopy\b/i;

/** 同一張照片該留哪一個檔案：像素多的、有拍攝時間的、檔案大的、檔名不像複製出來的。 */
export function byQuality(a: AlbumPhoto, b: AlbumPhoto): number {
  return b.look.width * b.look.height - a.look.width * a.look.height
    || Number(b.moment.from === 'taken') - Number(a.moment.from === 'taken')
    || b.file.size - a.file.size
    || Number(COPIED.test(a.file.name)) - Number(COPIED.test(b.file.name))
    || a.file.name.length - b.file.name.length
    || a.file.name.localeCompare(b.file.name, 'zh-Hant', { numeric: true });
}

const byTime = (a: AlbumPhoto, b: AlbumPhoto) => (
  a.moment.date.getTime() - b.moment.date.getTime() || a.file.name.localeCompare(b.file.name, 'zh-Hant', { numeric: true }));

/** 把連得起來的放在一起，回傳每張照片和誰一起。 */
function connect(photos: readonly AlbumPhoto[], links: readonly PhotoLink[]): Map<number, AlbumPhoto[]> {
  const parents = new Map(photos.map(({ id }) => [id, id]));
  const root = (id: number): number => {
    let top = id;
    while (parents.get(top) !== top) top = parents.get(top)!;
    parents.set(id, top);
    return top;
  };
  for (const { a, b } of links) if (parents.has(a) && parents.has(b)) parents.set(root(a), root(b));
  const members = new Map<number, AlbumPhoto[]>();
  for (const photo of photos) members.set(root(photo.id), [...members.get(root(photo.id)) ?? [], photo]);
  return new Map(photos.map(({ id }) => [id, members.get(root(id))!]));
}

/** 分組：確定重複的排前面，其餘依時間。只有一張的不列出來。 */
export function groupPhotos(photos: readonly AlbumPhoto[], links: readonly PhotoLink[]): PhotoGroup[] {
  const exact = connect(photos, links.filter(({ kind }) => kind === 'exact'));
  const same = connect(photos, links.filter(({ kind }) => kind !== 'similar'));
  for (const shot of new Set(same.values())) shot.sort(byQuality);
  const groups = [...new Set(connect(photos, links).values())].filter((members) => members.length > 1).map((members): PhotoGroup => {
    const shots = [...new Set(members.map(({ id }) => same.get(id)!))].sort((a, b) => byTime(a[0]!, b[0]!));
    return { shots, kind: shots.length > 1 ? 'similar' : exact.get(members[0]!.id)!.length === members.length ? 'exact' : 'same' };
  });
  const rank = { exact: 0, same: 0, similar: 1 };
  return groups.sort((a, b) => rank[a.kind] - rank[b.kind] || byTime(a.shots[0]![0]!, b.shots[0]![0]!));
}

/** 同一個場景一樣清楚的照片，最多差 1.14 倍；手稍微晃到就會差 1.5 倍以上。 */
const CLEARLY = 1.25;

/** 連拍裡最清楚的，以及比它糊很多的。都差不多清楚時就沒有。 */
export function compareSharpness({ shots }: PhotoGroup): { clearest: AlbumPhoto | null; blurry: AlbumPhoto[] } {
  const [first, ...rest] = shots.map(([best]) => best!).sort((a, b) => b.sharp - a.sharp);
  const blurry = rest.filter(({ sharp }) => first!.sharp > sharp * CLEARLY);
  return { clearest: first && blurry.length > 0 && blurry.length === rest.length ? first : null, blurry };
}

/** 建議不留的：同一張照片只留畫質最好的；很像的預設都留，也可以只留最清楚的那一張。 */
export function suggestDropped(groups: readonly PhotoGroup[], oneEach: boolean): Set<number> {
  const dropped = new Set<number>();
  for (const { shots } of groups) {
    const kept = oneEach ? [shots.map(([best]) => best!).reduce((top, photo) => (photo.sharp > top.sharp ? photo : top))] : shots.map(([best]) => best!);
    for (const { id } of shots.flat()) if (!kept.some((photo) => photo.id === id)) dropped.add(id);
  }
  return dropped;
}
