import { dosTime, pack, updateCrc } from './zip-blob';

const deflate = async (bytes: Uint8Array<ArrayBuffer>) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());

/**
 * Excel 與 Word 的檔案是一包放在 ZIP 裡的 XML。XML 壓縮後約十分之一；圖片已經壓過，直接放進去。
 * 檔名含資料夾，所以不能用 `zipBlobs`，它會把斜線換掉。
 */
export async function zipOffice(parts: ReadonlyArray<{ name: string; content: string | Uint8Array<ArrayBuffer> }>, type: string): Promise<Blob> {
  if (typeof CompressionStream === 'undefined') throw new Error('這個瀏覽器版本太舊，請更新後再試');
  const [time, date] = dosTime(undefined);
  const files: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let [offset, directoryBytes] = [0, 0];
  for (const { name, content } of parts) {
    const encoded = new TextEncoder().encode(name);
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    const packed = typeof content === 'string' ? await deflate(bytes) : bytes;
    const checksum = (updateCrc(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
    const common = [[20, 2], [0x0800, 2], [typeof content === 'string' ? 8 : 0, 2], [time, 2], [date, 2], [checksum, 4], [packed.length, 4], [bytes.length, 4], [encoded.length, 2], [0, 2]] as const;
    const header = pack([[0x04034b50, 4], ...common]);
    const record = pack([[0x02014b50, 4], [20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]]);
    files.push(header, encoded, packed);
    directory.push(record, encoded);
    offset += header.length + encoded.length + packed.length;
    directoryBytes += record.length + encoded.length;
  }
  const end = pack([[0x06054b50, 4], [0, 2], [0, 2], [parts.length, 2], [parts.length, 2], [directoryBytes, 4], [offset, 4], [0, 2]]);
  return new Blob([...files, ...directory, end], { type });
}

export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
/** XML 裡不能有控制字元，引號與角括號要換掉。 */
export const escapeXml = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
