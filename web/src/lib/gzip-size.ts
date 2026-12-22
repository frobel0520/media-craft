/** 網站通常會以 gzip 傳送文字檔，這個大小比檔案大小更接近實際下載量。瀏覽器不支援時回傳 null。 */
export async function measureGzipSize(bytes: ArrayBuffer): Promise<number | null> {
  if (typeof CompressionStream === 'undefined') return null;
  const stream = new CompressionStream('gzip');
  const writer = stream.writable.getWriter();
  const written = writer.write(new Uint8Array(bytes)).then(() => writer.close());
  const reader = stream.readable.getReader();
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
  }
  await written;
  return size;
}
