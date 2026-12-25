/**
 * 把彩色 JPEG 變成灰階：亮度本來就是分開存的，只留下亮度，不必重新壓縮，畫質完全不變。
 * 依 ITU-T T.81 自行撰寫；讀循序與漸進兩種，一律寫成循序。
 */
import { joinBytes } from './png';

/** 係數每像素 2 位元組，太大的圖片不處理，避免記憶體不足。 */
const MAX_PIXELS = 80_000_000;

/** 每種長度最大的碼，以及它對到第幾個符號。 */
interface Codes {
  largest: Int32Array;
  offset: Int32Array;
  symbols: Uint8Array;
}

function readCodes(counts: Uint8Array, symbols: Uint8Array): Codes {
  const [largest, offset] = [new Int32Array(18).fill(-1), new Int32Array(18)];
  let [code, index] = [0, 0];
  for (let length = 1; length <= 16; length++) {
    offset[length] = index - code;
    if (counts[length - 1]) {
      index += counts[length - 1]!;
      code += counts[length - 1]!;
      largest[length] = code - 1;
    }
    code <<= 1;
  }
  return { largest, offset, symbols };
}

class Broken extends Error {}

/** 讀壓縮過的資料；碰到標記就停，之後都當成 0。 */
class Bits {
  at: number;
  private held = 0;
  private count = 0;

  constructor(private readonly bytes: Uint8Array, start: number) {
    this.at = start;
  }

  bit(): number {
    if (!this.count) {
      const next = this.bytes[this.at];
      if (next === undefined) throw new Broken();
      this.count = 8;
      if (next === 0xff && this.bytes[this.at + 1] !== 0) this.held = 0;
      else {
        this.held = next;
        this.at += next === 0xff ? 2 : 1;
      }
    }
    this.count--;
    return (this.held >> this.count) & 1;
  }

  bits(length: number): number {
    let value = 0;
    for (let index = 0; index < length; index++) value = (value << 1) | this.bit();
    return value;
  }

  /** 有正負的數值：最高位是 0 表示負數。 */
  signed(length: number): number {
    if (!length) return 0;
    const value = this.bits(length);
    return value < 1 << (length - 1) ? value - (1 << length) + 1 : value;
  }

  symbol(codes: Codes | undefined): number {
    // 壞掉的檔案可能沒有附上編碼表。
    if (!codes) throw new Broken();
    const { largest, offset, symbols } = codes;
    let code = 0;
    for (let length = 1; length <= 16; length++) {
      code = (code << 1) | this.bit();
      if (code <= largest[length]!) return symbols[code + offset[length]!]!;
    }
    throw new Broken();
  }

  /** 跳過重新開始的標記。 */
  restart(): boolean {
    this.count = 0;
    while (this.bytes[this.at] === 0xff && this.bytes[this.at + 1] === 0xff) this.at++;
    if (this.bytes[this.at] !== 0xff || (this.bytes[this.at + 1]! & 0xf8) !== 0xd0) return false;
    this.at += 2;
    return true;
  }
}

interface Component {
  id: number;
  across: number;
  down: number;
  table: number;
}

interface Luma {
  width: number;
  height: number;
  /** 一列幾個 8×8 的方塊。 */
  columns: number;
  rows: number;
  blocks: Int16Array;
  quantization: Uint8Array;
}

function readLuma(bytes: Uint8Array): Luma | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const u16 = (at: number) => (bytes[at]! << 8) | bytes[at + 1]!;
  const tables: Array<Uint8Array | undefined> = [];
  const codes: { dc: Array<Codes | undefined>; ac: Array<Codes | undefined> } = { dc: [], ac: [] };
  let components: Component[] = [];
  let [width, height, interval] = [0, 0, 0];
  let progressive = false;
  let blocks: Int16Array | null = null;
  let quantization: Uint8Array | undefined;
  let scanned = false;
  let at = 2;

  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) { at++; continue; }
    if (marker === 0xd9) break;
    const end = at + 2 + u16(at + 2);
    if (end > bytes.length) return null;
    let from = at + 4;
    if (marker === 0xdb) {
      while (from < end) {
        const id = bytes[from++]!;
        if (id > 3 || from + 64 > end) return null; // 16 位元的表格
        tables[id] = bytes.slice(from, from + 64);
        from += 64;
      }
    } else if (marker === 0xc4) {
      while (from < end) {
        const id = bytes[from++]!;
        const counts = bytes.subarray(from, from + 16);
        const size = counts.reduce((sum, count) => sum + count, 0);
        codes[id >> 4 ? 'ac' : 'dc'][id & 15] = readCodes(counts, bytes.slice(from + 16, from + 16 + size));
        from += 16 + size;
      }
    } else if (marker === 0xdd) interval = u16(from);
    else if (marker === 0xee) {
      // Adobe 的標記寫明顏色有沒有換算過；直接存紅綠藍的沒有亮度可以取。
      if (bytes[from] === 0x41 && bytes[from + 1] === 0x64 && end - from >= 12 && bytes[from + 11] !== 1) return null;
    } else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8 && marker !== 0xcc) {
      if (marker > 0xc2 || bytes[from] !== 8 || components.length) return null;
      progressive = marker === 0xc2;
      [height, width] = [u16(from + 1), u16(from + 3)];
      const count = bytes[from + 5]!;
      if (count !== 3 || !width || !height || width * height > MAX_PIXELS) return null;
      components = Array.from({ length: count }, (_, index) => {
        const place = from + 6 + index * 3;
        return { id: bytes[place]!, across: bytes[place + 1]! >> 4, down: bytes[place + 1]! & 15, table: bytes[place + 2]! };
      });
      const [luma, ...others] = components as [Component, ...Component[]];
      // 「RGB」三個字母表示沒有換算過；亮度比顏色少的也不處理。
      if ((luma.id === 82 && others[0]!.id === 71) || others.some(({ across, down }) => across > luma.across || down > luma.down)) return null;
      blocks = new Int16Array(Math.ceil(width / 8) * Math.ceil(height / 8) * 64);
    } else if (marker === 0xda) {
      if (!blocks) return null;
      const chosen = Array.from({ length: bytes[from]! }, (_, index) => {
        const component = components.find(({ id }) => id === bytes[from + 1 + index * 2]);
        const table = bytes[from + 2 + index * 2]!;
        return component && { component, dc: codes.dc[table >> 4], ac: codes.ac[table & 15] };
      });
      if (chosen.some((each) => !each)) return null;
      const place = from + 1 + chosen.length * 2;
      const scan = { start: bytes[place]!, last: bytes[place + 1]!, high: bytes[place + 2]! >> 4, low: bytes[place + 2]! & 15 };
      quantization ??= tables[components[0]!.table];
      at = readScan(bytes, end, chosen as Scanned[], components, blocks, { width, height, interval, progressive, ...scan });
      scanned = true;
      continue;
    }
    at = end;
  }
  if (!blocks || !scanned || !quantization) return null;
  return { width, height, columns: Math.ceil(width / 8), rows: Math.ceil(height / 8), blocks, quantization };
}

type Scanned = { component: Component; dc: Codes | undefined; ac: Codes | undefined };
interface Scan {
  width: number;
  height: number;
  interval: number;
  progressive: boolean;
  start: number;
  last: number;
  high: number;
  low: number;
}

/** 讀一段掃描，亮度寫進 `blocks`，其他顏色只負責讀過去。回傳下一個標記的位置。 */
function readScan(bytes: Uint8Array, from: number, chosen: readonly Scanned[], components: readonly Component[], blocks: Int16Array, scan: Scan): number {
  const { width, height, interval, progressive, start, last, high, low } = scan;
  const luma = components[0]!;
  const skipTo = (at: number) => {
    while (at < bytes.length - 1 && !(bytes[at] === 0xff && bytes[at + 1] !== 0 && (bytes[at + 1]! & 0xf8) !== 0xd0 && bytes[at + 1] !== 0xff)) at++;
    return at;
  };
  // 漸進的檔案把每種顏色的細節分開存，不是亮度就整段跳過。
  if (chosen.length === 1 && chosen[0]!.component !== luma) return skipTo(from);

  const bits = new Bits(bytes, from);
  const [columns, rows] = [Math.ceil(width / 8), Math.ceil(height / 8)];
  const spare = new Int16Array(64);
  const before = new Int32Array(components.length);
  /** 接下來有幾個方塊沒有細節。 */
  let empty = 0;

  const first = (block: Int16Array, base: number, { dc, ac }: Scanned, which: number) => {
    let index = start;
    if (index === 0) {
      before[which]! += bits.signed(bits.symbol(dc));
      block[base] = before[which]! << low;
      index = 1;
    }
    const until = progressive ? last : 63;
    if (index > until) return;
    if (empty > 0) { empty--; return; }
    while (index <= until) {
      const symbol = bits.symbol(ac);
      const [run, size] = [symbol >> 4, symbol & 15];
      if (!size) {
        if (run === 15) { index += 16; continue; }
        if (run) empty = (1 << run) - 1 + bits.bits(run);
        return;
      }
      index += run;
      if (index > 63) throw new Broken();
      block[base + index++] = bits.signed(size) * (1 << low);
    }
  };

  /** 補上更細的一個位元。 */
  const improve = (block: Int16Array, base: number, { ac }: Scanned) => {
    if (start === 0) {
      if (bits.bit()) block[base]! |= 1 << low;
      return;
    }
    const step = 1 << low;
    const touch = (at: number) => {
      const value = block[at]!;
      if (bits.bit() && !(Math.abs(value) & step)) block[at] = value + (value > 0 ? step : -step);
    };
    let index = start;
    if (!empty) {
      while (index <= last) {
        const symbol = bits.symbol(ac);
        let run = symbol >> 4;
        let value = 0;
        if (symbol & 15) value = bits.bit() ? step : -step;
        else if (run < 15) {
          empty = (1 << run) + bits.bits(run);
          break;
        }
        for (; index <= last; index++) {
          if (block[base + index]) touch(base + index);
          else if (run-- === 0) {
            if (value) block[base + index] = value;
            index++;
            break;
          }
        }
      }
    }
    if (empty > 0) {
      for (; index <= last; index++) if (block[base + index]) touch(base + index);
      empty--;
    }
  };

  const single = chosen.length === 1;
  const [acrossMax, downMax] = [luma.across, luma.down];
  const [groupsAcross, groupsDown] = single ? [columns, rows] : [Math.ceil(width / (8 * acrossMax)), Math.ceil(height / (8 * downMax))];
  const total = groupsAcross * groupsDown;
  for (let group = 0; group < total; group++) {
    if (interval && group && group % interval === 0) {
      if (!bits.restart()) break;
      before.fill(0);
      empty = 0;
    }
    const [groupX, groupY] = [group % groupsAcross, Math.floor(group / groupsAcross)];
    for (const each of chosen) {
      const which = components.indexOf(each.component);
      const [across, down] = single ? [1, 1] : [each.component.across, each.component.down];
      for (let index = 0; index < across * down; index++) {
        const [x, y] = [groupX * across + (index % across), groupY * down + Math.floor(index / across)];
        // 邊緣湊滿整組的方塊不在圖片裡。
        const kept = which === 0 && x < columns && y < rows;
        const [block, base] = kept ? [blocks, (y * columns + x) * 64] : [spare, 0];
        if (progressive && high) improve(block, base, each);
        else first(block, base, each, which);
      }
    }
  }
  return skipTo(bits.at);
}

/** 出現次數越多的符號用越短的碼（T.81 附錄 K.2），最長 16 位元。 */
function planCodes(uses: Float64Array): { counts: Uint8Array; symbols: Uint8Array; code: Uint32Array; length: Uint8Array } {
  // 多一個假的符號，才不會有全部是 1 的碼。
  const weights = [...uses, 1];
  const sizes = new Int32Array(257);
  const next = new Int32Array(257).fill(-1);
  for (;;) {
    let [least, second] = [-1, -1];
    weights.forEach((weight, index) => {
      if (!weight) return;
      if (least < 0 || weight <= weights[least]!) [least, second] = [index, least];
      else if (second < 0 || weight <= weights[second]!) second = index;
    });
    if (second < 0) break;
    weights[least]! += weights[second]!;
    weights[second] = 0;
    let tail = least;
    for (;; tail = next[tail]!) { sizes[tail]!++; if (next[tail]! < 0) break; }
    next[tail] = second;
    for (let each = second; each >= 0; each = next[each]!) sizes[each]!++;
  }
  const lengths = new Int32Array(Math.max(33, Math.max(...sizes) + 1));
  for (const size of sizes) if (size) lengths[size]!++;
  for (let size = lengths.length - 1; size > 16; size--) {
    while (lengths[size]! > 0) {
      let shorter = size - 2;
      while (!lengths[shorter]) shorter--;
      lengths[size]! -= 2;
      lengths[size - 1]!++;
      lengths[shorter + 1]! += 2;
      lengths[shorter]!--;
    }
  }
  let longest = 16;
  while (!lengths[longest]) longest--;
  lengths[longest]!--;
  const symbols = Uint8Array.from([...uses.keys()].filter((symbol) => uses[symbol]).sort((a, b) => sizes[a]! - sizes[b]! || a - b));
  const plan = { counts: Uint8Array.from(lengths.subarray(1, 17)), symbols, code: new Uint32Array(256), length: new Uint8Array(256) };
  let [code, index] = [0, 0];
  for (let size = 1; size <= 16; size++) {
    for (let each = 0; each < lengths[size]!; each++) {
      plan.code[symbols[index]!] = code++;
      plan.length[symbols[index++]!] = size;
    }
    code <<= 1;
  }
  return plan;
}

const sizeOf = (value: number) => 32 - Math.clz32(Math.abs(value));

/** 依序走過每個要寫的符號與後面的數值。 */
function walk({ blocks }: Luma, dc: (size: number, value: number) => void, ac: (symbol: number, value: number) => void) {
  let before = 0;
  for (let base = 0; base < blocks.length; base += 64) {
    const change = blocks[base]! - before;
    before = blocks[base]!;
    dc(sizeOf(change), change);
    let run = 0;
    for (let index = 1; index < 64; index++) {
      const value = blocks[base + index]!;
      if (!value) { run++; continue; }
      for (; run > 15; run -= 16) ac(0xf0, 0);
      ac((run << 4) | sizeOf(value), value);
      run = 0;
    }
    if (run) ac(0, 0);
  }
}

function writeGray(luma: Luma): Uint8Array {
  const uses = { dc: new Float64Array(256), ac: new Float64Array(256) };
  walk(luma, (size) => { uses.dc[size]!++; }, (symbol) => { uses.ac[symbol]!++; });
  const [dc, ac] = [planCodes(uses.dc), planCodes(uses.ac)];

  let output = new Uint8Array(1 << 16);
  let [filled, held, count] = [0, 0, 0];
  const put = (value: number, length: number) => {
    if (filled + 8 > output.length) {
      const larger = new Uint8Array(output.length * 2);
      larger.set(output);
      output = larger;
    }
    held = (held << length) | value;
    count += length;
    while (count >= 8) {
      count -= 8;
      const byte = (held >> count) & 255;
      output[filled++] = byte;
      if (byte === 0xff) output[filled++] = 0;
    }
    held &= (1 << count) - 1;
  };
  const write = (plan: typeof dc) => (symbol: number, value: number) => {
    put(plan.code[symbol]!, plan.length[symbol]!);
    const size = symbol & 15;
    if (size) put(value > 0 ? value : value + (1 << size) - 1, size);
  };
  walk(luma, write(dc), write(ac));
  if (count) put((1 << (8 - count)) - 1, 8 - count);

  const { width, height, quantization } = luma;
  const segment = (marker: number, ...parts: ArrayLike<number>[]) => {
    const length = parts.reduce((sum, part) => sum + part.length, 2);
    return [[0xff, marker, length >> 8, length & 255], ...parts];
  };
  return joinBytes([
    [0xff, 0xd8],
    ...segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...segment(0xdb, [0], quantization),
    ...segment(0xc0, [8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0]),
    ...segment(0xc4, [0], dc.counts, dc.symbols, [0x10], ac.counts, ac.symbols),
    ...segment(0xda, [1, 1, 0, 0, 63, 0]),
    output.subarray(0, filled), [0xff, 0xd9],
  ]);
}

/** 只留下亮度的灰階 JPEG；不是一般的彩色 JPEG，或資料壞掉時是 null。 */
export function grayJpeg(bytes: Uint8Array): Uint8Array | null {
  try {
    const luma = readLuma(bytes);
    return luma && writeGray(luma);
  } catch (error) {
    if (error instanceof Broken) return null;
    throw error;
  }
}

