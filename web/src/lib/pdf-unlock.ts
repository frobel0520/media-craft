import {
  PDFArray, PDFBool, PDFDict, PDFHexString, PDFInvalidObject, PDFName, PDFNumber, PDFObjectStreamParser, PDFParser, PDFRawStream, PDFRef,
  PDFStreamWriter, PDFString, PDFXRefStreamParser, type PDFContext, type PDFObject,
} from 'pdf-lib';
import { type Bytes, decryptAes, decryptBlocks, hashPassword, importKey, join, md5, NO_IV, rc4 } from './pdf-crypt';
import { describePdfFailure } from './pdf-files';
import { PdfProblem } from './pdf-problem';
import type { PdfLock } from './pdf-limits';

type Method = 'none' | 'rc4' | 'aes128' | 'aes256';

/** 加密設定；`methods` 是文字、內容與附件各用哪一種。 */
interface Settings {
  revision: number;
  /** 檔案的金鑰有幾個位元組；有些檔案寫錯，依序試。 */
  lengths: number[];
  owner: Bytes;
  user: Bytes;
  ownerKey: Bytes;
  userKey: Bytes;
  permissions: number;
  id: Bytes;
  metadata: boolean;
  methods: { string: Method; stream: Method; file: Method };
  /** 自己指定加密方式的內容用。 */
  named: (filter: string) => Method;
}

interface Locked {
  context: PDFContext;
  /** 依檔案裡的順序，後面的取代前面的；放在一起的物件還沒解開。 */
  objects: Array<[PDFRef, PDFObject]>;
  /** 沒有加密時是 null。 */
  settings: Settings | null;
  recoverRoot: () => void;
}

const name = (value: string) => PDFName.of(value);
const ENDOBJ = [...'endobj'].map((letter) => letter.charCodeAt(0));
/** 密碼不足 32 個位元組時補上的固定內容（ISO 32000 演算法 2）。 */
const PADDING = Uint8Array.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a'.match(/../g)!, (pair) => parseInt(pair, 16));
/** 列印、修改與複製。 */
const RIGHTS = 0b1_1100;

/** pdf-lib 沒有公開、但換掉就能在解析時留住加密內容的部分。 */
interface ParserInside {
  context: PDFContext;
  parseIndirectObjectHeader(): PDFRef;
  skipWhitespaceAndComments(): void;
  parseObject(): PDFObject;
  matchKeyword(keyword: number[]): boolean;
  parseIndirectObject(): Promise<PDFRef>;
  maybeRecoverRoot(): void;
}

const hasRange = (object: PDFObject | undefined) => object instanceof PDFDict && object.has(name('ByteRange'));
/** 有數位簽章的物件；簽章也可能直接寫在欄位裡。 */
const isSigned = (object: PDFObject) => hasRange(object) || (object instanceof PDFDict && hasRange(object.get(name('V'))));
const bytesOf = (value: PDFObject | undefined): Bytes => (value instanceof PDFString || value instanceof PDFHexString ? value.asBytes() as Bytes : new Uint8Array());

function readSettings(context: PDFContext): Settings | null {
  const dict = context.lookup(context.trailerInfo.Encrypt);
  if (!(dict instanceof PDFDict)) return null;
  const number = (key: string, missing: number) => {
    const value = dict.lookup(name(key));
    return value instanceof PDFNumber ? value.asNumber() : missing;
  };
  const text = (key: string, length: number) => bytesOf(dict.lookup(name(key))).slice(0, length);
  if (dict.lookup(name('Filter')) !== name('Standard')) throw new PdfProblem('這份 PDF 用憑證加密，不是用密碼，不能解除');
  const version = number('V', 0);
  const revision = number('R', 0);
  if (![1, 2, 4, 5].includes(version) || revision < 2 || revision > 6) throw new PdfProblem('這份 PDF 的加密方式很少見，不能解除');

  const filters = dict.lookup(name('CF'));
  const named = (filter: string): Method => {
    const found = filters instanceof PDFDict ? filters.lookup(name(filter)) : undefined;
    const method = found instanceof PDFDict ? found.lookup(name('CFM')) : undefined;
    return method === name('V2') ? 'rc4' : method === name('AESV2') ? 'aes128' : method === name('AESV3') ? 'aes256' : 'none';
  };
  const method = (key: string, missing: Method): Method => {
    const filter = dict.lookup(name(key));
    return version < 4 ? 'rc4' : filter instanceof PDFName ? named(filter.decodeText()) : missing;
  };
  const stream = method('StmF', 'none');
  const length = Math.floor(number('Length', 40) / 8);
  const id = context.lookup(context.trailerInfo.ID);
  return {
    revision,
    lengths: version === 1 ? [5] : [...new Set(version === 2 ? [length] : [16, length])].filter((each) => each >= 5 && each <= 16),
    owner: text('O', revision < 5 ? 32 : 48), user: text('U', revision < 5 ? 32 : 48), ownerKey: text('OE', 32), userKey: text('UE', 32),
    permissions: number('P', -1),
    id: id instanceof PDFArray && id.size() ? bytesOf(id.lookup(0)) : new Uint8Array(),
    metadata: dict.lookup(name('EncryptMetadata')) !== PDFBool.False,
    methods: { string: method('StrF', 'none'), stream, file: method('EFF', stream) },
    named,
  };
}

/** 讀出所有物件，先不解開。pdf-lib 會直接拆開放在一起的物件，加密的檔案拆不了，所以自己先留著。 */
async function readLocked(file: File): Promise<Locked> {
  const parser = PDFParser.forBytesWithOptions(new Uint8Array(await file.arrayBuffer()), Infinity);
  const inside = parser as unknown as ParserInside;
  const recoverRoot = inside.maybeRecoverRoot.bind(parser);
  const objects: Locked['objects'] = [];
  inside.maybeRecoverRoot = () => {};
  inside.parseIndirectObject = async () => {
    const ref = inside.parseIndirectObjectHeader();
    inside.skipWhitespaceAndComments();
    const object = inside.parseObject();
    inside.skipWhitespaceAndComments();
    inside.matchKeyword(ENDOBJ);
    if (object instanceof PDFRawStream && object.dict.lookup(name('Type')) === name('XRef')) PDFXRefStreamParser.forStream(object).parseIntoContext();
    else {
      inside.context.assign(ref, object);
      objects.push([ref, object]);
    }
    return ref;
  };
  const context = await parser.parseDocument();
  return { context, objects, settings: readSettings(context), recoverRoot };
}

/** 舊的 PDF（R 2 到 4）：從密碼算出檔案的金鑰，不對時是 null。 */
function openOld(settings: Settings, password: Bytes): Bytes | null {
  const { revision, owner, user, permissions, id, metadata } = settings;
  const rights = new DataView(new ArrayBuffer(4));
  rights.setInt32(0, permissions, true);
  const padded = join(password, PADDING).slice(0, 32);
  for (const length of settings.lengths) {
    let key = md5(join(padded, owner, new Uint8Array(rights.buffer), id, revision >= 4 && !metadata ? new Uint8Array(4).fill(255) : new Uint8Array()));
    for (let round = 0; revision >= 3 && round < 50; round++) key = md5(key.subarray(0, length));
    key = key.slice(0, length);
    let check = revision === 2 ? PADDING : md5(join(PADDING, id));
    for (let round = 0; round < (revision === 2 ? 1 : 20); round++) check = rc4(key.map((byte) => byte ^ round), check);
    if (check.every((byte, index) => byte === user[index])) return key;
  }
  return null;
}

/** 擁有者的密碼可以解出打開檔案的密碼。 */
function openOldAsOwner(settings: Settings, password: Bytes): Bytes | null {
  const { revision } = settings;
  let key = md5(join(password, PADDING).slice(0, 32));
  for (let round = 0; revision >= 3 && round < 50; round++) key = md5(key);
  for (const length of settings.lengths) {
    let opened = settings.owner;
    for (let round = revision === 2 ? 0 : 19; round >= 0; round--) opened = rc4(key.subarray(0, length).map((byte) => byte ^ round), opened);
    const found = openOld(settings, opened);
    if (found) return found;
  }
  return null;
}

/** AES-256（R 5、6）：密碼只用來解開檔案的金鑰。 */
async function openNew({ revision, owner, user, ownerKey, userKey }: Settings, password: Bytes, asOwner: boolean): Promise<Bytes | null> {
  const [record, sealed, extra] = asOwner ? [owner, ownerKey, user] : [user, userKey, new Uint8Array()];
  const hash = async (salt: Bytes) => (revision === 5
    ? new Uint8Array(await crypto.subtle.digest('SHA-256', join(password, salt, extra)))
    : hashPassword(password, salt, extra));
  const check = await hash(record.slice(32, 40));
  if (record.length < 48 || !check.every((byte, index) => byte === record[index])) return null;
  return decryptBlocks(await importKey(await hash(record.slice(40, 48))), NO_IV, sealed);
}

/** 用密碼取得檔案的金鑰。`asOwner` 只當成擁有者的密碼；不對時是 null。 */
async function openWith(settings: Settings, password: string, asOwner: boolean): Promise<Bytes | null> {
  // 舊的 PDF 不用 UTF-8；兩種都試，才不會因為製作的軟體不同而打不開。
  const encodings = [new TextEncoder().encode(settings.revision < 5 ? password : password.normalize('NFKC')).slice(0, 127)];
  if (/^[\0-\xff]*$/.test(password)) encodings.push(Uint8Array.from(password, (letter) => letter.charCodeAt(0)));
  for (const bytes of encodings) {
    const key = settings.revision >= 5 ? await openNew(settings, bytes, asOwner) : asOwner ? openOldAsOwner(settings, bytes) : openOld(settings, bytes);
    if (key) return key;
  }
  return null;
}

/** 這份檔案要不要密碼。 */
export async function readPdfLock(file: File): Promise<PdfLock> {
  try {
    const { settings } = await readLocked(file);
    if (!settings) return 'none';
    if (await openWith(settings, '', true)) return 'free';
    return await openWith(settings, '', false) ? 'limits' : 'password';
  } catch (error) {
    throw describePdfFailure(file, error);
  }
}

/** 解開整份文件，存成沒有密碼的檔案。一定要有打開或設定限制時用的密碼，不會去試。 */
export async function unlockPdf(file: File, password: string, onProgress: (done: number, total: number) => void) {
  try {
    const { context, objects, settings, recoverRoot } = await readLocked(file);
    if (!settings) throw new PdfProblem('這份 PDF 沒有密碼');
    const key = await openWith(settings, password, true) ?? (password ? await openWith(settings, password, false) : null) ?? await openWith(settings, '', true);
    if (!key) throw new PdfProblem('密碼不對');

    const whole = settings.methods.stream === 'aes256' || settings.methods.string === 'aes256' ? await importKey(key) : null;
    /** 舊的加密方式，每個物件的金鑰都不同。 */
    const opener = ({ objectNumber, generationNumber }: PDFRef) => {
      let block: Promise<CryptoKey> | null = null;
      let flow: Bytes | null = null;
      const own = (aes: boolean) => md5(join(key, Uint8Array.of(objectNumber, objectNumber >> 8, objectNumber >> 16, generationNumber, generationNumber >> 8),
        aes ? Uint8Array.of(0x73, 0x41, 0x6c, 0x54) : new Uint8Array())).slice(0, Math.min(16, key.length + 5));
      return async (method: Method, data: Uint8Array): Promise<Uint8Array> => {
        if (method === 'none') return data;
        if (method === 'aes256') return decryptAes(whole ?? await importKey(key), data);
        if (method === 'rc4') return rc4(flow ??= own(false), data);
        return decryptAes(await (block ??= importKey(own(true))), data);
      };
    };
    type Open = ReturnType<typeof opener>;

    const openStrings = async (value: PDFObject, open: Open): Promise<PDFObject> => {
      if (value instanceof PDFString || value instanceof PDFHexString) {
        const text = await open(settings.methods.string, value.asBytes());
        return PDFHexString.of(Array.from(text, (byte) => byte.toString(16).padStart(2, '0')).join(''));
      }
      if (value instanceof PDFArray) {
        for (let index = 0; index < value.size(); index++) value.set(index, await openStrings(value.get(index), open));
      } else if (value instanceof PDFDict) {
        for (const [entry, item] of value.entries()) {
          // 簽章本身不加密。
          if (!(entry === name('Contents') && hasRange(value))) value.set(entry, await openStrings(item, open));
        }
      }
      return value;
    };
    const openStream = async ({ dict, contents }: PDFRawStream, open: Open) => {
      const type = dict.lookup(name('Type'));
      let method = type === name('EmbeddedFile') ? settings.methods.file : type === name('Metadata') && !settings.metadata ? 'none' : settings.methods.stream;
      // 內容可以自己指定加密方式；解開之後就不用再寫。
      const filters = dict.lookup(name('Filter'));
      if ((filters instanceof PDFArray ? filters.size() && filters.lookup(0) : filters) === name('Crypt')) {
        const parms = dict.lookup(name('DecodeParms'));
        const own = parms instanceof PDFArray ? parms.size() && parms.lookup(0) : parms;
        const chosen = own instanceof PDFDict ? own.lookup(name('Name')) : undefined;
        method = chosen instanceof PDFName ? settings.named(chosen.decodeText()) : 'none';
        for (const [entry, list] of [['Filter', filters], ['DecodeParms', parms]] as const) {
          if (list instanceof PDFArray && list.size() > 1) list.remove(0);
          else dict.delete(name(entry));
        }
      }
      const length = dict.lookup(name('Length'));
      const data = length instanceof PDFNumber && length.asNumber() < contents.length ? contents.subarray(0, length.asNumber()) : contents;
      await openStrings(dict, open);
      return PDFRawStream.of(dict, await open(method, data));
    };

    const encryption = context.lookup(context.trailerInfo.Encrypt);
    let reported = 0;
    for (const [index, [ref, object]] of objects.entries()) {
      const percent = Math.floor(((index + 1) / objects.length) * 100);
      if (percent > reported) onProgress(reported = percent, 100);
      if (object === encryption || !ref.objectNumber) continue;
      const open = opener(ref);
      if (!(object instanceof PDFRawStream)) context.assign(ref, await openStrings(object, open));
      else {
        const opened = await openStream(object, open);
        // 放在一起的物件是整包加密的，裡面的文字沒有再各自加密。
        if (opened.dict.lookup(name('Type')) === name('ObjStm')) await PDFObjectStreamParser.forStream(opened).parseIntoContext();
        else context.assign(ref, opened);
      }
    }
    if (context.trailerInfo.Encrypt instanceof PDFRef) context.delete(context.trailerInfo.Encrypt);
    context.trailerInfo.Encrypt = undefined;
    recoverRoot();
    const opened = context.enumerateIndirectObjects().map(([, object]) => object);
    if (opened.some((object) => object instanceof PDFInvalidObject)) throw new PdfProblem('檔案有一部分損壞，不能解除密碼');

    const catalog = context.lookup(context.trailerInfo.Root, PDFDict);
    const count = catalog.lookup(name('Pages'), PDFDict).lookup(name('Count'));
    const buffer = new Uint8Array(await PDFStreamWriter.forContext(context, Infinity).serializeToBuffer()).buffer;
    return { buffer, pageCount: count instanceof PDFNumber ? count.asNumber() : 0, signed: opened.some(isSigned), limited: (settings.permissions & RIGHTS) !== RIGHTS };
  } catch (error) {
    throw describePdfFailure(file, error);
  }
}
