import {
  ParseSpeeds, PDFArray, PDFCrossRefStream, PDFDict, PDFDocument, PDFHeader, PDFHexString, PDFInvalidObject, PDFName, PDFObjectStream,
  PDFRawStream, PDFRef, PDFStream, PDFString, PDFTrailer, type PDFContext, type PDFObject,
} from 'pdf-lib';
import { describePdfFailure, PdfProblem } from './pdf-files';

type Bytes = Uint8Array<ArrayBuffer>;
const OBJECTS_PER_STREAM = 100;
const NO_IV = new Uint8Array(16);
const { subtle } = crypto;
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const name = (value: string) => PDFName.of(value);

function join(...parts: Uint8Array[]): Bytes {
  const joined = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}

const toHex = (bytes: Uint8Array) => PDFHexString.of(Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''));
const importKey = (key: Bytes) => subtle.importKey('raw', key, 'AES-CBC', false, ['encrypt']);

/** 長度剛好是 16 的倍數、不補位的加密。瀏覽器一定會補一塊，所以去掉最後那一塊。 */
async function encryptBlocks(key: Bytes, iv: Bytes, data: Bytes): Promise<Bytes> {
  const encrypted = await subtle.encrypt({ name: 'AES-CBC', iv }, await importKey(key), data);
  return new Uint8Array(encrypted, 0, data.length);
}

/** ISO 32000-2 的演算法 2.B：反覆雜湊至少 64 次，讓試密碼變慢。 */
async function hashPassword(password: Bytes, salt: Bytes, user: Bytes = new Uint8Array()): Promise<Bytes> {
  let key: Bytes = new Uint8Array(await subtle.digest('SHA-256', join(password, salt, user)));
  for (let round = 1; ; round++) {
    const block = join(password, key, user);
    const encrypted = await encryptBlocks(key.slice(0, 16), key.slice(16, 32), join(...Array<Bytes>(64).fill(block)));
    const remainder = encrypted.subarray(0, 16).reduce((sum, byte) => sum + byte, 0) % 3;
    key = new Uint8Array(await subtle.digest(['SHA-256', 'SHA-384', 'SHA-512'][remainder], encrypted));
    if (round >= 64 && encrypted[encrypted.length - 1] <= round - 32) return key.slice(0, 32);
  }
}

/** 打開檔案需要的加密設定。檔案的金鑰是隨機的，再用密碼鎖住；兩種密碼都設成同一個，打開後不限制列印與複製。 */
async function encryptionSettings(context: PDFContext, fileKey: Bytes, password: string): Promise<PDFDict> {
  const secret = new TextEncoder().encode(password);
  const [userCheck, userSalt, ownerCheck, ownerSalt] = [random(8), random(8), random(8), random(8)];
  const user = join(await hashPassword(secret, userCheck), userCheck, userSalt);
  const owner = join(await hashPassword(secret, ownerCheck, user), ownerCheck, ownerSalt);
  // 權限 -4（全部允許）、T（說明資料也加密）、固定的 adb，最後補四個隨機位元組。
  const permissions = join(new Uint8Array([0xfc, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x54, 0x61, 0x64, 0x62]), random(4));
  return context.obj({
    Filter: 'Standard', V: 5, R: 6, Length: 256, P: -4,
    U: toHex(user),
    UE: toHex(await encryptBlocks(await hashPassword(secret, userSalt), NO_IV, fileKey)),
    O: toHex(owner),
    OE: toHex(await encryptBlocks(await hashPassword(secret, ownerSalt, user), NO_IV, fileKey)),
    Perms: toHex(await encryptBlocks(fileKey, NO_IV, permissions)),
    CF: { StdCF: { CFM: 'AESV3', AuthEvent: 'DocOpen', Length: 32 } },
    StmF: 'StdCF', StrF: 'StdCF',
  });
}

/** 整份文件以 AES-256 加密，沒有密碼就打不開。pdf-lib 沒有加密功能，所以自己寫出檔案。 */
export async function protectPdf(file: File, password: string, onProgress: (done: number, total: number) => void) {
  try {
    const document = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest });
    const { context, catalog } = document;
    const pageCount = document.getPageCount();
    const fileKey = random(32);
    const cipher = await importKey(fileKey);
    const encrypt = async (data: Uint8Array) => {
      const iv = random(16);
      return join(iv, new Uint8Array(await subtle.encrypt({ name: 'AES-CBC', iv }, cipher, data as Bytes)));
    };
    /** 換掉裡面所有的文字；參照指到的物件另外處理。 */
    const encryptStrings = async (value: PDFObject): Promise<PDFObject> => {
      if (value instanceof PDFString || value instanceof PDFHexString) return toHex(await encrypt(value.asBytes()));
      if (value instanceof PDFArray) {
        for (let index = 0; index < value.size(); index++) value.set(index, await encryptStrings(value.get(index)));
      } else if (value instanceof PDFDict) {
        for (const [key, item] of value.entries()) value.set(key, await encryptStrings(item));
      }
      return value;
    };
    const encryptStream = async (stream: PDFStream) => {
      await encryptStrings(stream.dict);
      return PDFRawStream.of(stream.dict, await encrypt(stream.getContents()));
    };

    // AES-256 是 PDF 1.7 之後才加進來的，標明之後舊的閱讀器才知道自己開不了。
    const extensions = catalog.lookup(name('Extensions'));
    const declared = extensions instanceof PDFDict ? extensions : context.obj({});
    declared.set(name('ADBE'), context.obj({ BaseVersion: '1.7', ExtensionLevel: 8 }));
    catalog.set(name('Extensions'), declared);

    const objects = context.enumerateIndirectObjects();
    let nextNumber = context.largestObjectNumber + 1;
    const encryptRef = PDFRef.of(nextNumber++);
    const id = toHex(random(16));
    const table = PDFCrossRefStream.create(context.obj({
      Root: context.trailerInfo.Root, Info: context.trailerInfo.Info, Encrypt: encryptRef, ID: [id, id],
    }));

    const parts: Bytes[] = [];
    let offset = 0;
    const append = (item: { sizeInBytes(): number; copyBytesInto(buffer: Uint8Array, offset: number): number }, before = '', after = '') => {
      const [head, tail] = [before, after].map((text) => new TextEncoder().encode(text));
      const bytes = new Uint8Array(head.length + item.sizeInBytes() + tail.length);
      bytes.set(head);
      item.copyBytesInto(bytes, head.length);
      bytes.set(tail, bytes.length - tail.length);
      parts.push(bytes);
      offset += bytes.length;
    };
    const write = (ref: PDFRef, object: PDFObject) => append(object, `${ref.objectNumber} ${ref.generationNumber} obj\n`, '\nendobj\n\n');

    append(PDFHeader.forVersion(1, 7), '', '\n\n');
    // 對照表要照物件編號排列，所以先記下位置，放在一起的物件最後才寫。
    const groups: Array<{ ref: PDFRef; members: Array<[PDFRef, PDFObject]> }> = [];
    let reported = 0;
    for (const [index, [ref, object]] of objects.entries()) {
      if (object instanceof PDFInvalidObject) throw new PdfProblem('檔案有一部分損壞，不能加密碼');
      if (object instanceof PDFStream || ref.generationNumber !== 0) {
        table.addUncompressedEntry(ref, offset);
        write(ref, object instanceof PDFStream ? await encryptStream(object) : await encryptStrings(object));
      } else {
        let group = groups.at(-1);
        if (!group || group.members.length === OBJECTS_PER_STREAM) groups.push(group = { ref: PDFRef.of(nextNumber++), members: [] });
        table.addCompressedEntry(ref, group.ref, group.members.length);
        group.members.push([ref, object]);
      }
      const percent = Math.floor(((index + 1) / objects.length) * 100);
      if (percent > reported) onProgress(reported = percent, 100);
    }
    table.addUncompressedEntry(encryptRef, offset);
    write(encryptRef, await encryptionSettings(context, fileKey, password));
    // 放在一起的物件整包加密，裡面的文字不必再各自加密。
    for (const { ref, members } of groups) {
      table.addUncompressedEntry(ref, offset);
      write(ref, await encryptStream(PDFObjectStream.withContextAndObjects(context, members)));
    }
    const tableRef = PDFRef.of(nextNumber++);
    const tableOffset = offset;
    table.dict.set(name('Size'), context.obj(nextNumber));
    table.addUncompressedEntry(tableRef, offset);
    write(tableRef, table);
    append(PDFTrailer.forLastCrossRefSectionOffset(tableOffset));

    return { buffer: join(...parts).buffer, pageCount };
  } catch (error) {
    throw describePdfFailure(file, error);
  }
}
