import type { OutputFormat } from '../types';

/** 交給瀏覽器編碼、而且不是每個瀏覽器都支援的格式。 */
const OPTIONAL_FORMATS: readonly OutputFormat[] = ['image/webp', 'image/avif'];

async function encodeSample(type: OutputFormat): Promise<string> {
  const canvas = new OffscreenCanvas(1, 1);
  canvas.getContext('2d')?.fillRect(0, 0, 1, 1);
  return (await canvas.convertToBlob({ type })).type;
}

/** 瀏覽器不支援時不會報錯，而是默默改給 PNG，所以實際編一張小圖來確認。 */
export async function findUnsupportedFormats(encode = encodeSample): Promise<OutputFormat[]> {
  const results = await Promise.all(OPTIONAL_FORMATS.map((type) => encode(type).catch(() => '')));
  return OPTIONAL_FORMATS.filter((type, index) => results[index] !== type);
}

/** 瀏覽器能不能自己存 WebP；Safari 不行，只能用內建的無損壓縮。 */
export const canWriteWebp = async (): Promise<boolean> => !(await findUnsupportedFormats()).includes('image/webp');

const FORMAT_NAMES: Record<string, string> = { 'image/webp': 'WebP', 'image/x-icon': 'ICO' };

export const formatName = (type: string): string => FORMAT_NAMES[type] ?? type.replace('image/', '').toUpperCase();
