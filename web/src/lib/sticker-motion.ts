import type { Box, Size } from './crop-box';

/** LINE Creators Market 動態貼圖的規格；來源見 docs/03-system-design.md 的「會動的貼圖」。 */
export const MOVING_STICKER: Size = { width: 320, height: 270 };
export const MOVING_COUNTS = [8, 16, 24] as const;
export const MOVING_MAX = 24;
export const MOVING_SECONDS = 4;
export const MOVING_MIN_FRAMES = 5;
export const MOVING_MAX_FRAMES = 20;
/** 上限是 1 MB，用十進位比較保險。 */
export const MOVING_MAX_BYTES = 1_000_000;

/** 圖案在某一格的樣子。 */
export interface Pose {
  /** 移動多少，和圖案寬高的比例。 */
  x: number;
  y: number;
  /** 順時針轉幾度。 */
  turn: number;
  /** 寬和高變成幾倍；負的寬是左右翻面。 */
  wide: number;
  tall: number;
}

export interface Movement {
  poses: readonly Pose[];
  /** 旋轉與縮放的中心，在圖案寬高的幾分之幾。 */
  pivot: readonly [x: number, y: number];
}

const REST: Pose = { x: 0, y: 0, turn: 0, wide: 1, tall: 1 };
export const STILL: Movement = { poses: [REST], pivot: [0.5, 0.5] };

const wave = (time: number) => Math.sin(2 * Math.PI * time);
const [CENTER, FEET] = [[0.5, 0.5], [0.5, 1]] as const;

/** `at` 是一輪裡的 0–1；0 的樣子最自然，因為不會動的地方只顯示第一格。 */
const MOTION_LIST = [
  {
    id: 'bounce', label: '跳動', pivot: FEET,
    at(time: number): Partial<Pose> {
      const phase = (2 * time + 0.5) % 1;
      const height = 4 * phase * (1 - phase);
      const squash = Math.max(0, 1 - 4 * height);
      return { y: -0.22 * height, wide: 1 + 0.08 * squash, tall: 1 - 0.12 * squash };
    },
  },
  { id: 'swing', label: '搖擺', pivot: FEET, at: (time: number): Partial<Pose> => ({ turn: 9 * wave(time) }) },
  { id: 'shake', label: '發抖', pivot: CENTER, at: (time: number): Partial<Pose> => ({ x: 0.04 * wave(2 * time), turn: 2 * wave(2 * time) }) },
  {
    id: 'pulse', label: '放大縮小', pivot: CENTER,
    at(time: number): Partial<Pose> {
      const scale = 1 - 0.08 * (1 - Math.cos(2 * Math.PI * time));
      return { wide: scale, tall: scale };
    },
  },
  { id: 'float', label: '飄浮', pivot: CENTER, at: (time: number): Partial<Pose> => ({ y: 0.07 * wave(time) }) },
  { id: 'spin', label: '轉圈', pivot: CENTER, at: (time: number): Partial<Pose> => ({ turn: 360 * time }) },
  {
    id: 'flip', label: '翻面', pivot: CENTER,
    at(time: number): Partial<Pose> {
      const wide = Math.cos(2 * Math.PI * time);
      // 剛好側面時留一點寬度，那一格才不會空白。
      return { wide: Math.abs(wide) < 0.06 ? 0.06 : wide };
    },
  },
] as const;
export type Motion = (typeof MOTION_LIST)[number]['id'];
export const MOTIONS: ReadonlyArray<{ id: Motion; label: string }> = MOTION_LIST.map(({ id, label }) => ({ id, label }));

/** 一輪幾秒、一輪裡動作做幾次。LINE 的播放時間要是整數秒。 */
export const SPEEDS = {
  slow: { label: '慢', seconds: 2, cycles: 1 }, normal: { label: '普通', seconds: 1, cycles: 1 }, fast: { label: '快', seconds: 1, cycles: 2 },
} as const;
export type Speed = keyof typeof SPEEDS;

/** 靜態圖套上動作後的每一格。 */
export function movementOf(motion: Motion, speed: Speed): Movement {
  const { at, pivot } = MOTION_LIST.find(({ id }) => id === motion)!;
  const { cycles } = SPEEDS[speed];
  return { pivot, poses: Array.from({ length: MOVING_MAX_FRAMES }, (_, index) => ({ ...REST, ...at(((index * cycles) / MOVING_MAX_FRAMES) % 1) })) };
}

/** 圖案放到最大、整段動作都不超出範圍的位置。 */
export function placeMoving(content: Size, area: Box, { poses, pivot }: Movement): Box {
  const [left, right, top, bottom] = [-pivot[0], 1 - pivot[0], -pivot[1], 1 - pivot[1]].map((side, index) => side * (index < 2 ? content.width : content.height));
  const [xs, ys]: [number[], number[]] = [[], []];
  for (const { x, y, turn, wide, tall } of poses) {
    const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
    for (const cornerX of [left! * wide, right! * wide]) {
      for (const cornerY of [top! * tall, bottom! * tall]) {
        xs.push(cornerX * cos - cornerY * sin + x * content.width);
        ys.push(cornerX * sin + cornerY * cos + y * content.height);
      }
    }
  }
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const scale = Math.min(area.width / (maxX - minX), area.height / (maxY - minY));
  return {
    x: area.x + (area.width - (minX + maxX) * scale) / 2 + left! * scale, y: area.y + (area.height - (minY + maxY) * scale) / 2 + top! * scale,
    width: content.width * scale, height: content.height * scale,
  };
}

/** 影片或 GIF 要取哪幾格，以及一輪播幾秒。 */
export interface Sampling { times: number[]; seconds: number }

/**
 * 從 `start` 開始取 `length` 秒，平均分成 5–20 格。播放時間調成最接近的整數秒；不到 0.7 秒的多播幾輪湊成一秒，才不會變成慢動作。
 * `frames` 是這一段原本有幾格，不必取得比它更密。
 */
export function sampleTimes(start: number, length: number, frames: number): Sampling {
  const rounds = length < 0.7 ? Math.max(1, Math.round(1 / length)) : 1;
  const count = Math.min(MOVING_MAX_FRAMES, Math.max(MOVING_MIN_FRAMES, Math.round(frames * rounds)));
  return {
    seconds: Math.min(MOVING_SECONDS, Math.max(1, Math.round(length * rounds))),
    times: Array.from({ length: count }, (_, index) => start + ((((index + 0.5) / count) * rounds) % 1) * length),
  };
}

/** 一輪 `seconds` 秒時，四秒內可以重複幾次。 */
export const playsWithin = (seconds: number) => Math.max(1, Math.floor(MOVING_SECONDS / seconds));
