/** QR Code 的內容：網址或文字、Wi-Fi 與聯絡人。掃描後手機會依格式問要不要連線或加入聯絡人。 */

export const WIFI_SECURITY = [
  { id: 'WPA', label: 'WPA、WPA2 或 WPA3（最常見）' }, { id: 'WEP', label: 'WEP（舊設備）' }, { id: 'nopass', label: '沒有密碼' },
] as const;

export interface WifiDetails {
  name: string;
  password: string;
  security: (typeof WIFI_SECURITY)[number]['id'];
  hidden: boolean;
}

export interface ContactDetails {
  name: string;
  phone: string;
  email: string;
  company: string;
  title: string;
  website: string;
}

/** 前後加反斜線才不會被當成分隔符號。 */
const escapeWifi = (text: string) => text.replace(/[\\;,:"]/g, '\\$&');
const escapeCard = (text: string) => text.trim().replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');

/** 名稱與密碼的空白也算數，所以不修剪。還沒填完時是空字串。 */
export function wifiContent({ name, password, security, hidden }: WifiDetails): string {
  if (!name || (security !== 'nopass' && !password)) return '';
  return `WIFI:T:${security};S:${escapeWifi(name)};${security === 'nopass' ? '' : `P:${escapeWifi(password)};`}${hidden ? 'H:true;' : ''};`;
}

export function contactContent({ name, phone, email, company, title, website }: ContactDetails): string {
  if (!name.trim()) return '';
  const optional = [
    ['ORG', company], ['TITLE', title], ['TEL;TYPE=CELL', phone], ['EMAIL', email], ['URL', website.trim() && withScheme(website)],
  ].flatMap(([key, value]) => (value.trim() ? [`${key}:${escapeCard(value)}`] : []));
  return ['BEGIN:VCARD', 'VERSION:3.0', `N:${escapeCard(name)};;;;`, `FN:${escapeCard(name)}`, ...optional, 'END:VCARD'].join('\r\n');
}

/** 看起來是網址但沒有開頭；手機會當成一般文字，不會直接打開。 */
export function looksLikeBareUrl(text: string): boolean {
  return /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(text.trim()) && !/^[\d.]+$/.test(text.trim());
}

export function withScheme(text: string): string {
  const trimmed = text.trim();
  return looksLikeBareUrl(trimmed) ? `https://${trimmed}` : trimmed;
}
