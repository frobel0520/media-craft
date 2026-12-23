/**
 * Pure zero-dependency GIF89a animated encoder.
 * Uses a 256-color global palette (6x6x6 RGB color cube + 40 grayscale levels)
 * and standard variable-width GIF LZW compression.
 */

export interface GifFrameInput {
  rgba: Uint8ClampedArray;
  delayCs: number; // centiseconds (1/100 s), minimum 2
}

const COLOR_CUBE_LEVELS = [0, 51, 102, 153, 204, 255] as const;

function buildGlobalPalette(): Uint8Array {
  const palette = new Uint8Array(256 * 3);
  let offset = 0;
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        palette[offset++] = COLOR_CUBE_LEVELS[r];
        palette[offset++] = COLOR_CUBE_LEVELS[g];
        palette[offset++] = COLOR_CUBE_LEVELS[b];
      }
    }
  }
  // Fill remaining 40 entries with smooth grayscale steps (excluding 0 and 255 already in cube)
  for (let i = 0; i < 40; i++) {
    const v = Math.round(((i + 1) * 255) / 41);
    palette[offset++] = v;
    palette[offset++] = v;
    palette[offset++] = v;
  }
  return palette;
}

const GLOBAL_PALETTE = buildGlobalPalette();

function mapRgbToIndex(r: number, g: number, b: number): number {
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  if (maxC - minC <= 10 && r > 6 && r < 249) {
    const grayIdx = Math.min(39, Math.max(0, Math.round((r * 41) / 255) - 1));
    return 216 + grayIdx;
  }
  const ri = Math.round((r * 5) / 255);
  const gi = Math.round((g * 5) / 255);
  const bi = Math.round((b * 5) / 255);
  return ri * 36 + gi * 6 + bi;
}

function quantizeFrame(rgba: Uint8ClampedArray, pixelCount: number): Uint8Array {
  const indices = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    const base = i * 4;
    indices[i] = mapRgbToIndex(rgba[base], rgba[base + 1], rgba[base + 2]);
  }
  return indices;
}

function lzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;

  const bytes: number[] = [];
  let bitBuffer = 0;
  let bitCount = 0;

  const emitCode = (code: number) => {
    bitBuffer |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      bytes.push(bitBuffer & 0xff);
      bitBuffer >>= 8;
      bitCount -= 8;
    }
  };

  let dict = new Map<number, number>();
  const resetDict = () => {
    dict = new Map<number, number>();
    codeSize = minCodeSize + 1;
    nextCode = eoiCode + 1;
  };

  emitCode(clearCode);
  if (indices.length === 0) {
    emitCode(eoiCode);
  } else {
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      const existing = dict.get(key);
      if (existing !== undefined) {
        prefix = existing;
      } else {
        emitCode(prefix);
        if (nextCode < 4096) {
          dict.set(key, nextCode++);
          if (nextCode > (1 << codeSize) && codeSize < 12) {
            codeSize++;
          }
        } else {
          emitCode(clearCode);
          resetDict();
        }
        prefix = k;
      }
    }
    emitCode(prefix);
    emitCode(eoiCode);
  }

  if (bitCount > 0) {
    bytes.push(bitBuffer & 0xff);
  }

  return Uint8Array.from(bytes);
}

function writeUint16LE(out: number[], value: number): void {
  out.push(value & 0xff, (value >> 8) & 0xff);
}

function writeSubBlocks(out: number[], data: Uint8Array): void {
  let offset = 0;
  while (offset < data.length) {
    const size = Math.min(255, data.length - offset);
    out.push(size);
    for (let i = 0; i < size; i++) {
      out.push(data[offset + i]);
    }
    offset += size;
  }
  out.push(0);
}

export function encodeAnimatedGif(
  width: number,
  height: number,
  frames: readonly GifFrameInput[],
): Uint8Array {
  if (width <= 0 || height <= 0 || width > 4096 || height > 4096) {
    throw new Error('GIF 的寬與高必須大於 0');
  }
  if (frames.length === 0) {
    throw new Error('至少需要一張影格才能產生 GIF');
  }

  const pixelCount = width * height;
  const out: number[] = [];

  // Header: GIF89a
  out.push(0x47, 0x49, 0x46, 0x38, 0x39, 0x61);

  // Logical Screen Descriptor (Global Color Table = 256 colors -> packed 0xF7)
  writeUint16LE(out, width);
  writeUint16LE(out, height);
  out.push(0xf7, 0x00, 0x00);

  // Global Color Table (768 bytes)
  for (let i = 0; i < GLOBAL_PALETTE.length; i++) {
    out.push(GLOBAL_PALETTE[i]);
  }

  // NETSCAPE2.0 Application Extension (infinite loop)
  out.push(
    0x21, 0xff, 0x0b,
    0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
    0x03, 0x01, 0x00, 0x00, 0x00,
  );

  const minCodeSize = 8;

  for (const frame of frames) {
    if (frame.rgba.length < pixelCount * 4) {
      throw new Error('有一張影格的畫面不完整，請重試');
    }
    const delayCs = Math.max(2, Math.min(65535, Math.round(frame.delayCs)));

    // Graphic Control Extension
    out.push(0x21, 0xf9, 0x04, 0x04);
    writeUint16LE(out, delayCs);
    out.push(0x00, 0x00);

    // Image Descriptor
    out.push(0x2c);
    writeUint16LE(out, 0);
    writeUint16LE(out, 0);
    writeUint16LE(out, width);
    writeUint16LE(out, height);
    out.push(0x00);

    // LZW Image Data
    out.push(minCodeSize);
    const indices = quantizeFrame(frame.rgba, pixelCount);
    const compressed = lzwEncode(indices, minCodeSize);
    writeSubBlocks(out, compressed);
  }

  // Trailer
  out.push(0x3b);
  return Uint8Array.from(out);
}
