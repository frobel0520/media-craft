import { describe, expect, it } from 'vitest';
import { contactContent, looksLikeBareUrl, wifiContent, withScheme } from './qr-content';

const wifi = { name: 'Home', password: 'example', security: 'WPA' as const, hidden: false };
const contact = { name: '王小明', phone: '', email: '', company: '', title: '', website: '' };

describe('wifiContent', () => {
  it('escapes separators and keeps spaces', () => {
    expect(wifiContent({ ...wifi, name: ' My;Wi:Fi ', password: 'a\\b,"c"' })).toBe('WIFI:T:WPA;S: My\\;Wi\\:Fi ;P:a\\\\b\\,\\"c\\";;');
  });

  it('leaves out the password of an open network', () => {
    expect(wifiContent({ ...wifi, security: 'nopass', hidden: true })).toBe('WIFI:T:nopass;S:Home;H:true;;');
  });

  it('is empty until it is complete', () => {
    expect(wifiContent({ ...wifi, name: '' })).toBe('');
    expect(wifiContent({ ...wifi, password: '' })).toBe('');
  });
});

describe('contactContent', () => {
  it('writes only the fields that were filled in', () => {
    expect(contactContent({ ...contact, phone: ' 0912-345-678 ', company: '範例, 公司', website: 'example.com' }).split('\r\n')).toEqual([
      'BEGIN:VCARD', 'VERSION:3.0', 'N:王小明;;;;', 'FN:王小明', 'ORG:範例\\, 公司', 'TEL;TYPE=CELL:0912-345-678', 'URL:https://example.com', 'END:VCARD',
    ]);
  });

  it('needs a name', () => expect(contactContent({ ...contact, name: ' ', phone: '0912' })).toBe(''));
});

describe('looksLikeBareUrl', () => {
  it.each(['example.com', 'www.example.com.tw/a?b=1', ' example.com ', 'example.com:8080', 'EXAMPLE.com#top'])('%s', (text) => {
    expect(looksLikeBareUrl(text)).toBe(true);
    expect(withScheme(text)).toBe(`https://${text.trim()}`);
  });

  it.each(['https://example.com', '明天 10.30 集合', '3.14', '203.0.113.5', 'user@example.com', 'hello', 'a.b c', ''])('not %s', (text) => {
    expect(looksLikeBareUrl(text)).toBe(false);
    expect(withScheme(text)).toBe(text);
  });
});
