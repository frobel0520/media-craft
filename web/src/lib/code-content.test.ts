import { describe, expect, it } from 'vitest';
import { readContent } from './code-content';
import { contactContent, wifiContent } from './qr-content';

const qr = (text: string) => readContent({ kind: 'qr', text });
const rows = (text: string) => Object.fromEntries(qr(text).rows.map(({ label, value }) => [label, value]));

describe('readContent', () => {
  it('opens only web pages, and shows which site it really is', () => {
    expect(qr('https://example.com/a?b=1')).toMatchObject({ name: '網址', link: { url: 'https://example.com/a?b=1', site: 'example.com' } });
    // 看起來像 example.com，其實是另一個網站。
    expect(qr('https://example.com@evil.test/').link?.site).toBe('evil.test');
    expect(qr('https://еxample.com/').link?.site).toMatch(/^xn--/);
    for (const text of ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/hosts', 'intent://x', 'https://', 'example.com']) expect(qr(text).link).toBeUndefined();
  });

  it('gives back the name and password that were put in', () => {
    const [name, password] = ['我家;2樓', 'a\\b:c"d,e '];
    const wifi = qr(wifiContent({ name, password, security: 'WPA', hidden: true }));
    expect(wifi.rows).toEqual([
      { label: '網路名稱', value: name }, { label: '密碼', value: password }, { label: '加密方式', value: 'WPA' }, { label: '隱藏的網路', value: '是' },
    ]);
    expect(wifi.copy).toEqual({ text: password, what: '密碼' });
    expect(qr('WIFI:S:cafe;;').copy).toEqual({ text: 'cafe', what: '網路名稱' });
    expect(qr('WIFI:nothing').name).toBe('文字');
  });

  it('reads both kinds of contact cards', () => {
    const card = contactContent({ name: '王小明', phone: '0912-345-678', email: 'user@example.com', company: '範例, 公司', title: '工程師', website: 'example.com' });
    expect(rows(card)).toEqual({ 姓名: '王小明', 電話: '0912-345-678', Email: 'user@example.com', 公司: '範例, 公司', 職稱: '工程師', 網站: 'https://example.com' });
    expect(rows('BEGIN:VCARD\nVERSION:2.1\nN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=E7=8E=8B;=E5=A4=A7\nitem1.TEL:1\nTEL;HOME:2\nNOTE:a long\n  line\nEND:VCARD')).toEqual({ 姓名: '王 大', 電話: '1、2', 備註: 'a long line' });
    expect(rows('MECARD:N:Lin,Amy;TEL:123;EMAIL:user@example.com;URL:https\\://example.com;;')).toEqual({ 姓名: 'Lin,Amy', 電話: '123', Email: 'user@example.com', 網站: 'https://example.com' });
    expect(rows('BEGIN:VCARD\nEND:VCARD')).toHaveProperty('內容');
  });

  it('explains the QR codes and the barcode on a Taiwanese e-invoice', () => {
    const left = `AB123456781151225${'9876'}${'00000050'}${'00000054'}${'00000000'}${'12345678'}${'x'.repeat(24)}`;
    expect(left).toHaveLength(77);
    expect(rows(`${left}:**********:2:2:1:紅茶:1:35:三明治:1:49`)).toEqual({
      發票號碼: 'AB-12345678', 日期: '2026/12/25', 隨機碼: '9876', 總計: '84 元', 賣方統一編號: '12345678', 品項: '紅茶 × 1（單價 35）、三明治 × 1（單價 49）',
    });
    expect(rows(`${left}:**********:1:1:2:57SF6Iy2`)).not.toHaveProperty('品項');
    expect(qr('**                ').rows[0]!.value).toBe('（沒有其他品項）');
    expect(qr(left.replace('1151225', '1151325')).name).toBe('文字');
    const barcode = readContent({ kind: 'code39', text: '11512AB123456789876' });
    expect(barcode.rows.map(({ value }) => value)).toEqual(['AB-12345678', '2026 年 11–12 月', '9876']);
    expect(readContent({ kind: 'code39', text: '/ABC+123' }).name).toBe('發票載具（手機條碼）');
    expect(readContent({ kind: 'code39', text: '11511AB123456789876' }).name).toBe('一維條碼');
  });

  it('warns about sign-in secrets and names the rest', () => {
    expect(qr('otpauth://totp/x?secret=ABC').note).toContain('不要傳給別人');
    expect(qr('tel:+886212345678')).toMatchObject({ name: '電話', copy: { text: '+886212345678' } });
    expect(readContent({ kind: 'ean13', text: '9789861234567' }).name).toBe('書號（ISBN）');
    expect(readContent({ kind: 'ean13', text: '4710088412348' }).name).toBe('商品條碼');
    expect(readContent({ kind: 'code128', text: 'A\x1dB' }).rows[0]!.value).toBe('A B');
    expect(qr('你好').name).toBe('文字');
  });
});
