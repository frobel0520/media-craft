/** 一次讀一大塊，在裡面往前走時不必每次都等檔案。 */
export class BlobWindow {
  private bytes: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  private start = 0;

  constructor(private readonly blob: Blob, private readonly chunk: number) {}

  /** 從 `at` 開始的 `length` 個位元組；到檔尾時比較短。 */
  async read(at: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
    const end = Math.min(this.blob.size, at + length);
    if (at < this.start || end > this.start + this.bytes.length) {
      this.bytes = new Uint8Array(await this.blob.slice(at, Math.min(this.blob.size, at + Math.max(length, this.chunk))).arrayBuffer());
      this.start = at;
    }
    return this.bytes.subarray(at - this.start, Math.max(at, end) - this.start);
  }
}
