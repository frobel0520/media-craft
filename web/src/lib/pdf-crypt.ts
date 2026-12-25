export type Bytes = Uint8Array<ArrayBuffer>;

const { subtle } = crypto;
const EMPTY: Bytes = new Uint8Array();
export const NO_IV: Bytes = new Uint8Array(16);

export function join(...parts: Uint8Array[]): Bytes {
  const joined = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}

export const importKey = (key: Bytes) => subtle.importKey('raw', key, 'AES-CBC', false, ['encrypt', 'decrypt']);

/** 長度剛好是 16 的倍數、不補位的加密。瀏覽器一定會補一塊，所以去掉最後那一塊。 */
export async function encryptBlocks(key: Bytes, iv: Bytes, data: Bytes): Promise<Bytes> {
  const encrypted = await subtle.encrypt({ name: 'AES-CBC', iv }, await importKey(key), data);
  return new Uint8Array(encrypted, 0, data.length);
}

/** 不檢查補位的解密。瀏覽器遇到補位不對就整段失敗，所以先接上一塊正確的補位。 */
export async function decryptBlocks(key: CryptoKey, iv: Bytes, data: Bytes): Promise<Bytes> {
  if (!data.length) return EMPTY;
  const padding = await subtle.encrypt({ name: 'AES-CBC', iv: data.slice(-16) }, key, EMPTY);
  return new Uint8Array(await subtle.decrypt({ name: 'AES-CBC', iv }, key, join(data, new Uint8Array(padding))));
}

/** 前 16 個位元組是初始值，最後有補位。有些軟體寫的長度或補位不對，能讀多少算多少。 */
export async function decryptAes(key: CryptoKey, data: Uint8Array): Promise<Bytes> {
  const whole = data.slice(0, data.length - (data.length % 16)) as Bytes;
  const plain = await decryptBlocks(key, whole.slice(0, 16), whole.slice(16));
  const padding = plain.at(-1) ?? 0;
  return padding >= 1 && padding <= 16 ? plain.subarray(0, plain.length - padding) : plain;
}

/** ISO 32000-2 的演算法 2.B：反覆雜湊至少 64 次，讓試密碼變慢。 */
export async function hashPassword(password: Bytes, salt: Bytes, user: Bytes = EMPTY): Promise<Bytes> {
  let key: Bytes = new Uint8Array(await subtle.digest('SHA-256', join(password, salt, user)));
  for (let round = 1; ; round++) {
    const block = join(password, key, user);
    const encrypted = await encryptBlocks(key.slice(0, 16), key.slice(16, 32), join(...Array<Bytes>(64).fill(block)));
    const remainder = encrypted.subarray(0, 16).reduce((sum, byte) => sum + byte, 0) % 3;
    key = new Uint8Array(await subtle.digest(['SHA-256', 'SHA-384', 'SHA-512'][remainder], encrypted));
    if (round >= 64 && encrypted[encrypted.length - 1] <= round - 32) return key.slice(0, 32);
  }
}

/** 舊的 PDF 用的加密；加密與解密是同一個動作。 */
export function rc4(key: Uint8Array, data: Uint8Array): Bytes {
  const state = Uint8Array.from({ length: 256 }, (_, index) => index);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + state[i] + key[i % key.length]) & 255;
    [state[i], state[j]] = [state[j], state[i]];
  }
  const output = new Uint8Array(data.length);
  for (let at = 0, i = 0, j = 0; at < data.length; at++) {
    i = (i + 1) & 255;
    const a = state[i];
    j = (j + a) & 255;
    const b = state[j];
    state[i] = b;
    state[j] = a;
    output[at] = data[at] ^ state[(a + b) & 255];
  }
  return output;
}

const MD5_TURNS = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const MD5_ADD = Int32Array.from({ length: 64 }, (_, index) => Math.floor(Math.abs(Math.sin(index + 1)) * 2 ** 32));

/** RFC 1321。瀏覽器沒有提供；只用來讀舊 PDF，不用來保護新檔案。 */
export function md5(data: Uint8Array): Bytes {
  const padded = new Uint8Array((((data.length + 8) >> 6) + 1) * 64);
  padded.set(data);
  padded[data.length] = 0x80;
  const words = new DataView(padded.buffer);
  words.setUint32(padded.length - 8, data.length << 3, true);
  words.setUint32(padded.length - 4, data.length >>> 29, true);
  const sum = Int32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476);
  for (let start = 0; start < padded.length; start += 64) {
    let [a, b, c, d] = sum;
    for (let step = 0; step < 64; step++) {
      const round = step >> 4;
      const [mixed, word] = [
        [(b & c) | (~b & d), step],
        [(d & b) | (~d & c), 5 * step + 1],
        [b ^ c ^ d, 3 * step + 5],
        [c ^ (b | ~d), 7 * step],
      ][round];
      const turn = MD5_TURNS[round * 4 + (step & 3)];
      const value = (a + mixed + MD5_ADD[step] + words.getInt32(start + (word & 15) * 4, true)) | 0;
      [a, b, c, d] = [d, (b + ((value << turn) | (value >>> (32 - turn)))) | 0, b, c];
    }
    sum[0] += a;
    sum[1] += b;
    sum[2] += c;
    sum[3] += d;
  }
  const output = new DataView(new ArrayBuffer(16));
  sum.forEach((value, index) => output.setInt32(index * 4, value, true));
  return new Uint8Array(output.buffer);
}
