const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});

export const updateCrc = (crc: number, bytes: Uint8Array) => {
  let value = crc;
  for (let at = 0; at < bytes.length; at++) value = CRC_TABLE[(value ^ bytes[at]!) & 0xff]! ^ (value >>> 8);
  return value;
};

/** 一次只讀一小段，再大的檔案也不會整個放進記憶體。 */
const CHUNK_BYTES = 4 * 1024 * 1024;

async function crc32(blob: Blob, onRead: (bytes: number) => void): Promise<number> {
  let crc = 0xffffffff;
  for (let at = 0; at < blob.size; at += CHUNK_BYTES) {
    const bytes = new Uint8Array(await blob.slice(at, at + CHUNK_BYTES).arrayBuffer());
    crc = updateCrc(crc, bytes);
    onRead(bytes.length);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 依序寫入小端序的欄位；數字後面是位元組數。 */
export function pack(fields: ReadonlyArray<readonly [value: number, bytes: 2 | 4]>): Uint8Array<ArrayBuffer> {
  const view = new DataView(new ArrayBuffer(fields.reduce((sum, [, bytes]) => sum + bytes, 0)));
  let at = 0;
  for (const [value, bytes] of fields) {
    if (bytes === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += bytes;
  }
  return new Uint8Array(view.buffer);
}

/** ZIP 的時間用當地時間，兩秒一格，從 1980 年開始。沒有指定時用固定的日期，同樣的內容才會做出同樣的檔案。 */
export function dosTime(modified: number | undefined): [time: number, date: number] {
  const at = new Date(modified ?? NaN);
  if (!(at.getFullYear() >= 1980 && at.getFullYear() < 2108)) return [0, 0x5421];
  return [
    (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1), ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(),
  ];
}

/** ZIP 用 32 位元記錄位置，再大就要另一種格式，有些系統打不開。 */
export const ZIP_MAX_BYTES = 0xffffffff;

/**
 * 把大檔案打包成 ZIP，不再壓縮。只讀過一遍算檢查碼，內容直接引用原本的檔案，
 * 不像 Rust 的 `build_zip` 要把全部內容放進記憶體，適合影片。
 */
export async function zipBlobs(
  files: ReadonlyArray<{ name: string; blob: Blob; /** 檔案的修改時間，單位是毫秒。 */ modified?: number }>,
  { onProgress, signal }: { onProgress?: (percent: number) => void; signal?: AbortSignal } = {},
): Promise<Blob> {
  const total = files.reduce((sum, { blob }) => sum + blob.size, 0);
  let done = 0;
  const parts: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0;
  let directoryBytes = 0;
  for (const { name, blob, modified } of files) {
    const encoded = new TextEncoder().encode(name.replace(/[\\/]/g, '_'));
    const [time, date] = dosTime(modified);
    const checksum = await crc32(blob, (bytes) => {
      signal?.throwIfAborted();
      done += bytes;
      onProgress?.((100 * done) / total);
    });
    // 版本 2.0、檔名是 UTF-8、不壓縮。
    const common = [[20, 2], [0x0800, 2], [0, 2], [time, 2], [date, 2], [checksum, 4], [blob.size, 4], [blob.size, 4], [encoded.length, 2], [0, 2]] as const;
    const header = pack([[0x04034b50, 4], ...common]);
    const record = pack([[0x02014b50, 4], [20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]]);
    parts.push(header, encoded, blob);
    directory.push(record, encoded);
    offset += header.length + encoded.length + blob.size;
    directoryBytes += record.length + encoded.length;
  }
  if (offset + directoryBytes > ZIP_MAX_BYTES) throw new RangeError('超過 ZIP 的大小上限');
  const end = pack([[0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [directoryBytes, 4], [offset, 4], [0, 2]]);
  return new Blob([...parts, ...directory, end], { type: 'application/zip' });
}
