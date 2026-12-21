import { describe, expect, it } from 'vitest';
import { encodeAnimatedGif } from './gif-encode';

describe('encodeAnimatedGif', () => {
  it('produces a valid GIF89a stream with NETSCAPE2.0 loop and multiple frames', () => {
    const frame1 = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < 16; i++) {
      frame1[i * 4] = 255;
      frame1[i * 4 + 1] = 0;
      frame1[i * 4 + 2] = 0;
      frame1[i * 4 + 3] = 255;
    }
    const frame2 = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < 16; i++) {
      frame2[i * 4] = 128;
      frame2[i * 4 + 1] = 128;
      frame2[i * 4 + 2] = 128;
      frame2[i * 4 + 3] = 255;
    }

    const bytes = encodeAnimatedGif(4, 4, [
      { rgba: frame1, delayCs: 10 },
      { rgba: frame2, delayCs: 15 },
    ]);

    // GIF89a header
    expect(String.fromCharCode(...bytes.slice(0, 6))).toBe('GIF89a');
    // Width = 4, Height = 4 (LE)
    expect(bytes[6]).toBe(4);
    expect(bytes[7]).toBe(0);
    expect(bytes[8]).toBe(4);
    expect(bytes[9]).toBe(0);
    // Global color table flag + 256 colors (0xF7)
    expect(bytes[10]).toBe(0xf7);
    // NETSCAPE2.0 extension starts right after 13-byte header + 768-byte palette = offset 781
    expect(bytes[781]).toBe(0x21);
    expect(bytes[782]).toBe(0xff);
    expect(String.fromCharCode(...bytes.slice(784, 795))).toBe('NETSCAPE2.0');
    // Trailer
    expect(bytes[bytes.length - 1]).toBe(0x3b);
  });

  it('rejects invalid dimensions or empty frames', () => {
    expect(() => encodeAnimatedGif(0, 4, [])).toThrow();
    expect(() => encodeAnimatedGif(4, 4, [])).toThrow();
  });
});
