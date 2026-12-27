import type { MovingKind } from './moving-image';

/** 會動的圖片。PNG 與 WebP 也可能不會動，要打開才知道，見 `moves`。 */
export const MOVING_ACCEPT = '.gif,.webp,.png,.apng,image/gif,image/webp,image/png,image/apng';

export const MOVING_KINDS: ReadonlyArray<{ id: MovingKind; name: string; about: string }> = [
  { id: 'gif', name: 'GIF', about: '到處都能播' },
  { id: 'webp', name: 'WebP', about: '檔案小、顏色完整' },
  { id: 'png', name: 'APNG', about: '畫質不變，檔案較大' },
];

export const movingName = (kind: MovingKind) => MOVING_KINDS.find(({ id }) => id === kind)!.name;

/** PNG 會動的標記一定在畫面資料前面；前面可能有色彩設定，多讀一些。 */
const HEAD_BYTES = 256 * 1024;

/** 這個 WebP 或 PNG 會不會動；只讀檔案開頭。讀不到時當成不會動。 */
export async function moves(file: Blob): Promise<boolean> {
  const bytes = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer().catch(() => new ArrayBuffer(0)));
  const nameAt = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (nameAt(0) === 'RIFF' && nameAt(8) === 'WEBP') return nameAt(12) === 'VP8X' && (bytes[20]! & 2) !== 0;
  if (nameAt(1) !== 'PNG\r') return false;
  const view = new DataView(bytes.buffer);
  for (let at = 8; at + 8 <= bytes.length && nameAt(at + 4) !== 'IDAT'; at += 12 + view.getUint32(at)) if (nameAt(at + 4) === 'acTL') return true;
  return false;
}
