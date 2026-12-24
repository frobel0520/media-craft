export type PlayOrder = 'forward' | 'backward' | 'both';

export const PLAY_ORDERS: readonly { id: PlayOrder; label: string }[] = [
  { id: 'forward', label: '照原本的順序' },
  { id: 'backward', label: '倒著播' },
  { id: 'both', label: '播完再倒回來' },
];

export const PLAY_TIMES = [1, 2, 3, 5, 10] as const;

export const timesLabel = (times: number) => (times === 1 ? '播一次' : `播 ${times} 次`);
