/** 預覽的播放位置。影片播放器與逐格播放的 GIF 都符合，文字與打碼的欄位才能共用。 */
export interface Playhead extends Pick<EventTarget, 'addEventListener' | 'removeEventListener'> {
  currentTime: number;
  readonly paused: boolean;
  pause(): void;
  /** 目前這一格結束的時間；影片播放器不知道，所以沒有。 */
  readonly frameEnd?: number;
  /** 目前這一格的畫面；影片播放器本身就是畫面。 */
  readonly picture?: CanvasImageSource;
}

/** 目前這一格的中間；字幕看這個時間決定要不要出現，很短的句子才不會落在兩格之間。 */
export const middleOf = ({ currentTime, frameEnd = currentTime }: Playhead) => (currentTime + frameEnd) / 2;

/** 目前可以畫的畫面；影片還沒讀到時是 null。 */
export function pictureOf(player: Playhead): CanvasImageSource | null {
  if (player.picture) return player.picture;
  const video = player as HTMLVideoElement;
  return video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA ? video : null;
}
