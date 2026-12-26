import { decodeImage } from './decode-image';
import { lookAt, SIDE, type Look } from './photo-match';

/** 看清不清楚時，長邊都換成這個大小，才能互相比較。 */
const LONG = 1024;
const THUMBNAIL = 360;

/** 細節的明暗變化有多大。同一個場景裡，數字越大越清楚；不同的場景不能比。 */
export function sharpness(pixels: ArrayLike<number>, width: number, height: number): number {
  const light = (x: number, y: number) => { const at = (y * width + x) * 4; return 0.299 * pixels[at]! + 0.587 * pixels[at + 1]! + 0.114 * pixels[at + 2]!; };
  let sum = 0;
  for (let y = 1; y < height - 1; y += 2) {
    for (let x = 1; x < width - 1; x += 2) sum += (4 * light(x, y) - light(x - 1, y) - light(x + 1, y) - light(x, y - 1) - light(x, y + 1)) ** 2;
  }
  return Math.sqrt((4 * sum) / Math.max(1, (width - 2) * (height - 2)));
}

/** 一個方向縮成 128 格。越靠近中間的像素算越多，並且和隔壁的格子重疊，細紋才不會因為大小不同而變成不同的花樣。 */
function squeeze(from: ArrayLike<number>, length: number, step: number, lines: number, gap: number): Float32Array {
  const to = new Float32Array(SIDE * lines * 4);
  const reach = Math.max(1, length / SIDE);
  for (let cell = 0; cell < SIDE; cell++) {
    const middle = ((cell + 0.5) * length) / SIDE - 0.5;
    const shares: number[] = [];
    const first = Math.max(0, Math.ceil(middle - reach));
    for (let at = first; at <= Math.min(length - 1, middle + reach); at++) shares.push(1 - Math.abs(at - middle) / reach);
    const total = shares.reduce((sum, share) => sum + share, 0);
    shares.forEach((share, index) => {
      for (let line = 0; line < lines; line++) {
        for (let part = 0; part < 3; part++) to[(line * SIDE + cell) * 4 + part]! += (from[(first + index) * step + line * gap + part]! * share) / total;
      }
    });
  }
  return to;
}

/** 縮成 128 × 128 格的 RGBA，每格是那個範圍的平均。 */
export function shrink(pixels: ArrayLike<number>, width: number, height: number): Float32Array {
  const across = squeeze(pixels, width, 4, height, width * 4);
  // 第二次的「一行」是一欄，做完要轉回來。
  const down = squeeze(across, height, SIDE * 4, SIDE, 4);
  const result = new Float32Array(SIDE * SIDE * 4);
  for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) for (let part = 0; part < 3; part++) result[(y * SIDE + x) * 4 + part] = down[(x * SIDE + y) * 4 + part]!;
  return result;
}

function draw(bitmap: ImageBitmap, long: number, grow: boolean): CanvasRenderingContext2D {
  const scale = long / Math.max(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * (grow ? scale : Math.min(1, scale))));
  canvas.height = Math.max(1, Math.round(bitmap.height * (grow ? scale : Math.min(1, scale))));
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  // 透明的地方當成白色。
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return context;
}

const readPixels = (context: CanvasRenderingContext2D) => context.getImageData(0, 0, context.canvas.width, context.canvas.height);

export interface SeenPhoto { look: Look; sharp: number; thumbnail: Blob }

/** 解碼一次，把比對、清晰度與縮圖要用的都準備好。 */
export async function seePhoto(file: File): Promise<SeenPhoto> {
  const bitmap = await decodeImage(file);
  try {
    const look = readPixels(draw(bitmap, LONG, false));
    // 小圖放大之後會比原圖模糊，才比得出哪一張清楚。
    const large = Math.max(bitmap.width, bitmap.height) < LONG ? readPixels(draw(bitmap, LONG, true)) : look;
    const small = draw(bitmap, THUMBNAIL, false).canvas;
    const thumbnail = await new Promise<Blob | null>((resolve) => small.toBlob(resolve, 'image/jpeg', 0.85));
    if (!thumbnail) throw new Error('Cannot encode the thumbnail');
    return {
      look: lookAt(shrink(look.data, look.width, look.height), bitmap.width, bitmap.height), sharp: sharpness(large.data, large.width, large.height), thumbnail,
    };
  } finally {
    bitmap.close();
  }
}
