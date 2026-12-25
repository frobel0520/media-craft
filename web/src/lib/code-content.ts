import type { FoundCode } from './code-read';

/** 讀出的內容整理成看得懂的樣子。 */
export interface CodeContent {
  /** 是什麼，例如「網址」「Wi-Fi」。 */
  name: string;
  rows: Array<{ label: string; value: string }>;
  /** 按「複製」得到的文字，以及按鈕上要說明複製的是什麼。 */
  copy: { text: string; what?: string };
  /** 只有一般網頁才能直接開啟。 */
  link?: { url: string; site: string };
  note?: string;
}

const KINDS: Record<FoundCode['kind'], string> = {
  qr: 'QR Code', ean13: 'EAN-13 條碼', ean8: 'EAN-8 條碼', upca: 'UPC-A 條碼', code128: 'Code 128 條碼', code39: 'Code 39 條碼',
};
export const kindName = (kind: FoundCode['kind']) => KINDS[kind];

type Row = readonly [label: string, value: string | false | undefined];
const listRows = (rows: readonly Row[]) => rows.flatMap(([label, value]) => (value ? [{ label, value }] : []));
const plain = (name: string, text: string, rest: Partial<CodeContent> = {}): CodeContent => ({ name, rows: [{ label: '內容', value: text }], copy: { text }, ...rest });

/** 用分號隔開的欄位，`\` 後面的符號照原樣；Wi-Fi 與舊式名片都是這種寫法。 */
function readFields(text: string): Map<string, string[]> {
  const fields = new Map<string, string[]>();
  for (const [, key, value] of text.matchAll(/([A-Za-z0-9-]+):((?:\\[\s\S]|[^\\;])*);?/g)) {
    const list = fields.get(key!.toUpperCase()) ?? [];
    fields.set(key!.toUpperCase(), [...list, value!.replace(/\\([\s\S])/g, '$1')]);
  }
  return fields;
}

function readWifi(text: string): CodeContent | null {
  const fields = readFields(text.slice(5));
  const name = fields.get('S')?.[0];
  if (!name) return null;
  const password = fields.get('P')?.[0];
  const type = fields.get('T')?.[0]?.toUpperCase();
  return {
    name: 'Wi-Fi',
    rows: listRows([
      ['網路名稱', name], ['密碼', password || '沒有密碼'], ['加密方式', type && type !== 'NOPASS' && type], ['隱藏的網路', fields.get('H')?.[0]?.toLowerCase() === 'true' && '是'],
    ]),
    copy: password ? { text: password, what: '密碼' } : { text: name, what: '網路名稱' },
  };
}

const contact = (rows: readonly Row[], text: string): CodeContent => {
  const list = listRows(rows);
  if (!list.length) return plain('聯絡人', text);
  return { name: '聯絡人', rows: list, copy: { text: list.map(({ label, value }) => `${label}：${value}`).join('\n') } };
};

function readVcard(text: string): CodeContent {
  // 太長的一行會折到下一行，開頭多一個空白。
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const all = (key: string) => lines.flatMap((line) => {
    const match = /^(?:[\w-]+\.)?([\w-]+)((?:;[^:]*)?):(.*)$/.exec(line);
    if (match?.[1]!.toUpperCase() !== key) return [];
    let value = match[3]!;
    if (/ENCODING=QUOTED-PRINTABLE/i.test(match[2]!)) {
      try {
        value = decodeURIComponent(value.replaceAll('%', '%25').replace(/=([0-9A-F]{2})/gi, '%$1'));
      } catch {
        // 不是 UTF-8，照原樣顯示。
      }
    }
    // 姓名與地址的各部分用分號隔開。
    return value.split(/(?<!\\);/).map((part) => part.replace(/\\n/gi, ' ').replace(/\\(.)/g, '$1').trim()).filter(Boolean).join(' ') || [];
  }).join('、');
  return contact([
    ['姓名', all('FN') || all('N')], ['電話', all('TEL')], ['Email', all('EMAIL')], ['公司', all('ORG')], ['職稱', all('TITLE')], ['網站', all('URL')], ['地址', all('ADR')], ['備註', all('NOTE')],
  ], text);
}

function readMecard(text: string): CodeContent {
  const fields = readFields(text.slice(7));
  const all = (key: string) => fields.get(key)?.filter(Boolean).join('、');
  return contact([['姓名', all('N')], ['電話', all('TEL')], ['Email', all('EMAIL')], ['公司', all('ORG')], ['網站', all('URL')], ['地址', all('ADR')], ['備註', all('NOTE')]], text);
}

const fromRepublic = (year: string) => Number(year) + 1911;
const invoiceNumber = (text: string) => `${text.slice(0, 2)}-${text.slice(2)}`;

/** 電子發票左邊的 QR Code：前 77 碼位置固定，後面是品項。 */
function readInvoice(text: string): CodeContent | null {
  const match = /^([A-Z]{2}\d{8})(\d{3})(\d{2})(\d{2})(\d{4})([\dA-F]{8})([\dA-F]{8})(\d{8})(\d{8})/i.exec(text);
  if (!match || text.length < 77) return null;
  const [, number, year, month, day, random, , total, buyer, seller] = match as unknown as string[];
  if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31) return null;
  const [, , , , coding, ...items] = text.slice(77).split(':');
  const goods: string[] = [];
  // 每一項是品名、數量與單價；用 Base64 存的不解。
  if (coding === '0' || coding === '1') for (let at = 0; at + 2 < items.length; at += 3) goods.push(`${items[at]!.trim()} × ${items[at + 1]!.trim()}（單價 ${items[at + 2]!.trim()}）`);
  const rows = listRows([
    ['發票號碼', invoiceNumber(number!)], ['日期', `${fromRepublic(year!)}/${month}/${day}`], ['隨機碼', random], ['總計', `${parseInt(total!, 16).toLocaleString('en-US')} 元`],
    ['賣方統一編號', seller], ['買方統一編號', buyer !== '00000000' && buyer], ['品項', goods.join('、')],
  ]);
  return { name: '電子發票', rows, copy: { text: rows.map(({ label, value }) => `${label}：${value}`).join('\n') } };
}

function readQr(text: string): CodeContent {
  if (/^WIFI:/i.test(text)) {
    const wifi = readWifi(text);
    if (wifi) return wifi;
  }
  if (/^BEGIN:VCARD/i.test(text)) return readVcard(text);
  if (/^MECARD:/i.test(text)) return readMecard(text);
  if (/^https?:\/\//i.test(text.trim())) {
    try {
      const { href, hostname } = new URL(text.trim());
      return {
        name: '網址', rows: [{ label: '網址', value: text.trim() }], copy: { text: text.trim() }, link: { url: href, site: hostname },
      };
    } catch {
      return plain('文字', text);
    }
  }
  if (/^otpauth(-migration)?:/i.test(text)) return plain('兩步驟驗證設定', text, { note: '裡面有登入用的密鑰，不要傳給別人。' });
  const simple = /^(tel|mailto|smsto|sms|geo):(.+)$/is.exec(text);
  if (simple) {
    const [name, label] = { tel: ['電話', '電話號碼'], mailto: ['Email', '收件人'], smsto: ['簡訊', '號碼與內容'], sms: ['簡訊', '號碼與內容'], geo: ['地點', '座標'] }[simple[1]!.toLowerCase()]!;
    return { name: name!, rows: [{ label: label!, value: simple[2]! }], copy: { text: simple[2]! } };
  }
  // 右邊的 QR Code 用兩個星號開頭。
  if (text.startsWith('**')) return plain('電子發票的其他品項', text.slice(2).trim() || '（沒有其他品項）', { copy: { text } });
  return readInvoice(text) ?? plain('文字', text);
}

export function readContent({ kind, text }: Pick<FoundCode, 'kind' | 'text'>): CodeContent {
  if (kind === 'qr') return readQr(text);
  if (kind === 'ean13' && /^97[89]/.test(text)) return plain('書號（ISBN）', text);
  if (kind === 'ean13' || kind === 'ean8' || kind === 'upca') return plain('商品條碼', text);
  if (kind === 'code39' && /^\/[\dA-Z.+-]{7}$/.test(text)) return plain('發票載具（手機條碼）', text);
  const invoice = kind === 'code39' && /^(\d{3})(\d{2})([A-Z]{2}\d{8})(\d{4})$/.exec(text);
  if (invoice) {
    const [, year, month, number, random] = invoice as unknown as string[];
    const last = Number(month);
    if (last >= 2 && last <= 12 && last % 2 === 0) {
      const rows = listRows([['發票號碼', invoiceNumber(number!)], ['期別', `${fromRepublic(year!)} 年 ${last - 1}–${last} 月`], ['隨機碼', random]]);
      return { name: '電子發票', rows, copy: { text: rows.map(({ label, value }) => `${label}：${value}`).join('\n') } };
    }
  }
  return plain('一維條碼', text.replaceAll('\x1d', ' '));
}
