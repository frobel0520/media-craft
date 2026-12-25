import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { decryptAes, encryptBlocks, importKey, md5, rc4 } from './pdf-crypt';

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const ascii = (text: string) => new TextEncoder().encode(text);

it('computes MD5 for every way a message can end in a block', () => {
  for (let length = 0; length < 200; length++) {
    const data = Uint8Array.from({ length }, (_, index) => (index * 37 + length) & 255);
    expect(hex(md5(data)), String(length)).toBe(createHash('md5').update(data).digest('hex'));
  }
});

it('computes RC4', () => {
  // 公開的測試值。
  expect(hex(rc4(ascii('Key'), ascii('Plaintext')))).toBe('bbf316e8d940af0ad3');
  expect(hex(rc4(ascii('Wiki'), ascii('pedia')))).toBe('1021bf0420');
});

it('reads AES data that is cut short or padded wrongly', async () => {
  const [raw, iv] = [new Uint8Array(16).fill(7), new Uint8Array(16).fill(9)];
  const key = await importKey(raw);
  const locked = async (plain: Uint8Array<ArrayBuffer>) => {
    const data = await encryptBlocks(raw, iv, plain);
    return new Uint8Array([...iv, ...data]);
  };
  const padded = new Uint8Array(32).fill(65);
  padded.fill(6, 26);
  expect(new TextDecoder().decode(await decryptAes(key, await locked(padded)))).toBe('A'.repeat(26));
  // 補位不對時全部留著。
  expect(await decryptAes(key, await locked(new Uint8Array(32).fill(65)))).toHaveLength(32);
  // 尾巴多了幾個位元組，或根本沒有內容。
  expect(new TextDecoder().decode(await decryptAes(key, new Uint8Array([...await locked(padded), 10])))).toBe('A'.repeat(26));
  for (const length of [0, 5, 16, 20]) expect(await decryptAes(key, new Uint8Array(length))).toHaveLength(0);
});
