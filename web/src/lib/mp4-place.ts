const MAX_BOXES = 1000;

/** 依路徑找 MP4 裡的一塊資料，只讀每塊的開頭，不必把整個檔案讀進來。 */
async function findBox(file: Blob, path: readonly string[]): Promise<Blob | null> {
  const [wanted, ...rest] = path;
  if (!wanted) return file;
  let at = 0;
  for (let count = 0; count < MAX_BOXES && at + 8 <= file.size; count++) {
    const header = new DataView(await file.slice(at, at + 16).arrayBuffer());
    let [size, start] = [header.getUint32(0), 8];
    if (size === 1 && header.byteLength === 16) [size, start] = [Number(header.getBigUint64(8)), 16];
    if (size === 0) size = file.size - at;
    if (size < start) return null;
    const kind = String.fromCharCode(...new Uint8Array(header.buffer, 4, 4));
    if (kind === wanted) return findBox(file.slice(at + start, at + size), rest);
    at += size;
  }
  return null;
}

/** Android 手機把座標與機型寫在這裡，不在一般的標籤裡；沒有時是空字串。 */
export async function readMp4Note(file: Blob, name: '©xyz' | '©mak' | '©mod'): Promise<string> {
  const box = await findBox(file, ['moov', 'udta', name]);
  if (!box || box.size < 4) return '';
  // 兩個位元組的長度、兩個位元組的語言，然後是文字。
  const length = new DataView(await box.slice(0, 2).arrayBuffer()).getUint16(0);
  return new TextDecoder().decode(await box.slice(4, 4 + Math.min(length, 200)).arrayBuffer()).trim();
}

/** 3GP 規格的座標，舊款手機與部分軟體使用；寫成和 `©xyz` 一樣的格式。 */
export async function readMp4Loci(file: Blob): Promise<string> {
  const box = await findBox(file, ['moov', 'udta', 'loci']);
  if (!box) return '';
  const bytes = new Uint8Array(await box.slice(0, 1024).arrayBuffer());
  // 版本與語言共 6 個位元組，接著是以 0 結尾的地名，再來是一個位元組的用途。
  const name = bytes.indexOf(0, 6);
  if (name < 0 || name + 10 > bytes.length) return '';
  const view = new DataView(bytes.buffer);
  const signed = (at: number) => `${view.getInt32(at) < 0 ? '-' : '+'}${Math.abs(view.getInt32(at) / 65_536).toFixed(4)}`;
  return `${signed(name + 6)}${signed(name + 2)}/`;
}
