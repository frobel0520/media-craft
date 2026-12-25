/** 最近用過的功能，只記名稱，存在這個瀏覽器裡。 */
const KEY = 'media-craft.recent';
export const RECENT_MAX = 6;

export function readRecent(): string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((title) => typeof title === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

function save(titles: readonly string[]) {
  try {
    if (titles.length > 0) window.localStorage.setItem(KEY, JSON.stringify(titles));
    else window.localStorage.removeItem(KEY);
  } catch {
    // 無痕視窗可能不能存，只是下次不會列出來。
  }
}

/** 最新的放最前面。 */
export function addRecent(titles: readonly string[], title: string): string[] {
  const next = [title, ...titles.filter((each) => each !== title)].slice(0, RECENT_MAX);
  save(next);
  return next;
}

export function clearRecent(): string[] {
  save([]);
  return [];
}
