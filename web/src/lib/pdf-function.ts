import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFStream, type PDFContext, type PDFObject } from 'pdf-lib';

/** 輸入幾個數字、得到幾個數字的規則，例如「金色 70%」換算成印刷的四種墨水。 */
export type PdfFunction = (inputs: readonly number[]) => number[];

const name = (value: string) => PDFName.of(value);
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function numbersOf(value: PDFObject | undefined, context: PDFContext): number[] | null {
  const list = value && context.lookup(value);
  if (!(list instanceof PDFArray)) return null;
  const numbers = list.asArray().map((each) => context.lookup(each));
  return numbers.every((each) => each instanceof PDFNumber) ? numbers.map((each) => (each as PDFNumber).asNumber()) : null;
}

/** 讀出 PDF 的函式（ISO 32000-1 §7.10）；看不懂時是 null。 */
export function readFunction(value: PDFObject | undefined, context: PDFContext, depth = 0): PdfFunction | null {
  const found = value && context.lookup(value);
  if (depth > 8) return null;
  if (found instanceof PDFArray) {
    // 每個輸出各有一個函式。
    const each = found.asArray().map((one) => readFunction(one, context, depth + 1));
    return each.every((one) => one !== null) ? (inputs) => each.flatMap((one) => one!(inputs)) : null;
  }
  const dict = found instanceof PDFStream ? found.dict : found;
  if (!(dict instanceof PDFDict)) return null;
  const kind = dict.lookup(name('FunctionType'));
  const domain = numbersOf(dict.get(name('Domain')), context);
  const range = numbersOf(dict.get(name('Range')), context);
  if (!(kind instanceof PDFNumber) || !domain) return null;
  const inner = kind.asNumber() === 0 && found instanceof PDFRawStream ? readSamples(found, domain, range, context)
    : kind.asNumber() === 2 ? readPower(dict, context)
      : kind.asNumber() === 3 ? readPieces(dict, domain, context, depth)
        : kind.asNumber() === 4 && found instanceof PDFRawStream ? readProgram(found) : null;
  if (!inner) return null;
  return (inputs) => {
    const outputs = inner(inputs.map((input, index) => clamp(input, domain[index * 2] ?? 0, domain[index * 2 + 1] ?? 1)));
    return range ? outputs.slice(0, range.length / 2).map((output, index) => clamp(output, range[index * 2]!, range[index * 2 + 1]!)) : outputs;
  };
}

function readPower(dict: PDFDict, context: PDFContext): PdfFunction | null {
  const from = numbersOf(dict.get(name('C0')), context) ?? [0];
  const to = numbersOf(dict.get(name('C1')), context) ?? [1];
  const power = dict.lookup(name('N'));
  if (!(power instanceof PDFNumber)) return null;
  return ([input = 0]) => from.map((start, index) => start + input ** power.asNumber() * ((to[index] ?? start) - start));
}

function readPieces(dict: PDFDict, domain: readonly number[], context: PDFContext, depth: number): PdfFunction | null {
  const list = dict.lookup(name('Functions'));
  const bounds = numbersOf(dict.get(name('Bounds')), context);
  const encode = numbersOf(dict.get(name('Encode')), context);
  if (!(list instanceof PDFArray) || !bounds || !encode) return null;
  const pieces = list.asArray().map((each) => readFunction(each, context, depth + 1));
  if (!pieces.length || pieces.some((piece) => !piece)) return null;
  return ([input = 0]) => {
    let index = 0;
    while (index < bounds.length && input >= bounds[index]!) index++;
    const [low, high] = [index ? bounds[index - 1]! : domain[0]!, bounds[index] ?? domain[1]!];
    const [start, end] = [encode[index * 2] ?? 0, encode[index * 2 + 1] ?? 1];
    return pieces[index]!([high === low ? start : start + ((input - low) / (high - low)) * (end - start)]);
  };
}

function readSamples(stream: PDFRawStream, domain: readonly number[], range: readonly number[] | null, context: PDFContext): PdfFunction | null {
  const { dict } = stream;
  const size = numbersOf(dict.get(name('Size')), context);
  const depth = dict.lookup(name('BitsPerSample'));
  if (!size || !range || !(depth instanceof PDFNumber) || size.length > 4) return null;
  const [bits, outputs] = [depth.asNumber(), range.length / 2];
  const encode = numbersOf(dict.get(name('Encode')), context) ?? size.flatMap((count) => [0, count - 1]);
  const decode = numbersOf(dict.get(name('Decode')), context) ?? range;
  const bytes = decodePDFRawStream(stream).decode();
  const largest = 2 ** bits - 1;
  const sample = (index: number) => {
    let value = 0;
    for (let at = index * bits, left = bits; left > 0;) {
      const take = Math.min(left, 8 - (at & 7));
      value = value * 2 ** take + (((bytes[at >> 3] ?? 0) >> (8 - (at & 7) - take)) & ((1 << take) - 1));
      at += take;
      left -= take;
    }
    return value / largest;
  };
  return (inputs) => {
    const places = size.map((count, index) => {
      const [low, high] = [domain[index * 2]!, domain[index * 2 + 1]!];
      const part = high === low ? 0 : ((inputs[index] ?? 0) - low) / (high - low);
      return clamp(encode[index * 2]! + part * (encode[index * 2 + 1]! - encode[index * 2]!), 0, count - 1);
    });
    const result = Array.from({ length: outputs }, () => 0);
    // 附近的取樣點依遠近混合。
    for (let corner = 0; corner < 1 << size.length; corner++) {
      let [weight, at, step] = [1, 0, 1];
      size.forEach((count, index) => {
        const base = Math.min(Math.floor(places[index]!), count - 1);
        const [upper, part] = [(corner >> index) & 1, places[index]! - base];
        weight *= upper ? part : 1 - part;
        at += Math.min(base + upper, count - 1) * step;
        step *= count;
      });
      if (weight) for (let index = 0; index < outputs; index++) result[index]! += weight * sample(at * outputs + index);
    }
    return result.map((value, index) => decode[index * 2]! + value * (decode[index * 2 + 1]! - decode[index * 2]!));
  };
}

type Step = number | string | Step[];

const TWO: Record<string, (a: number, b: number) => number> = {
  add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, div: (a, b) => (b ? a / b : 0), idiv: (a, b) => (b ? Math.trunc(a / b) : 0), mod: (a, b) => (b ? a % b : 0),
  exp: (a, b) => a ** b, atan: (a, b) => ((Math.atan2(a, b) * 180) / Math.PI + 360) % 360,
  eq: (a, b) => Number(a === b), ne: (a, b) => Number(a !== b), gt: (a, b) => Number(a > b), ge: (a, b) => Number(a >= b), lt: (a, b) => Number(a < b), le: (a, b) => Number(a <= b),
  and: (a, b) => a & b, or: (a, b) => a | b, xor: (a, b) => a ^ b, bitshift: (a, b) => (b > 0 ? a << b : a >> -b),
};
const ONE: Record<string, (a: number) => number> = {
  abs: Math.abs, neg: (a) => -a, ceiling: Math.ceil, floor: Math.floor, round: Math.round, truncate: Math.trunc, cvi: Math.trunc, cvr: (a) => a, sqrt: (a) => Math.sqrt(Math.max(0, a)),
  sin: (a) => Math.sin((a * Math.PI) / 180), cos: (a) => Math.cos((a * Math.PI) / 180), ln: (a) => Math.log(a), log: (a) => Math.log10(a), not: (a) => (a === 0 || a === 1 ? 1 - a : ~a),
};
const STACK = new Set(['pop', 'exch', 'dup', 'copy', 'index', 'roll', 'if', 'ifelse', 'true', 'false']);

/** 小型的 PostScript 程式，特別色常用。 */
function readProgram(stream: PDFRawStream): PdfFunction | null {
  const words = new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode()).replace(/%[^\r\n]*/g, ' ').match(/[{}]|[^\s{}]+/g) ?? [];
  let at = 0;
  let broken = false;
  const block = (): Step[] => {
    const steps: Step[] = [];
    for (; at < words.length;) {
      const word = words[at++]!;
      if (word === '}') return steps;
      if (word === '{') steps.push(block());
      else if (Number.isFinite(Number(word))) steps.push(Number(word));
      else {
        if (!(word in TWO) && !(word in ONE) && !STACK.has(word)) broken = true;
        steps.push(word);
      }
    }
    broken = true;
    return steps;
  };
  if (words[at++] !== '{') return null;
  const program = block();
  if (broken) return null;

  const run = (steps: readonly Step[], stack: number[]) => {
    steps.forEach((step, index) => {
      if (typeof step === 'number') stack.push(step);
      else if (typeof step !== 'string') return;
      else if (step in TWO) {
        const b = stack.pop() ?? 0;
        stack.push(TWO[step]!(stack.pop() ?? 0, b));
      } else if (step in ONE) stack.push(ONE[step]!(stack.pop() ?? 0));
      else if (step === 'pop') stack.pop();
      else if (step === 'exch') stack.push(...stack.splice(-2).reverse());
      else if (step === 'dup') stack.push(stack.at(-1) ?? 0);
      else if (step === 'copy') {
        const count = stack.pop() ?? 0;
        if (count > 0) stack.push(...stack.slice(-count));
      } else if (step === 'index') {
        const back = stack.pop() ?? 0;
        stack.push(stack.at(-1 - back) ?? 0);
      } else if (step === 'roll') {
        const turn = stack.pop() ?? 0;
        const count = stack.pop() ?? 0;
        if (count <= 0) return;
        const part = stack.splice(-count);
        const shift = ((turn % count) + count) % count;
        stack.push(...part.slice(count - shift), ...part.slice(0, count - shift));
      } else if (step === 'if') {
        if (stack.pop()) run(steps[index - 1] as Step[], stack);
      } else if (step === 'ifelse') run(steps[stack.pop() ? index - 2 : index - 1] as Step[], stack);
      else stack.push(Number(step === 'true'));
    });
  };
  return (inputs) => {
    const stack = [...inputs];
    run(program, stack);
    return stack.map((value) => (Number.isFinite(value) ? value : 0));
  };
}
