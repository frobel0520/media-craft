import { PDFHexString, PDFName, PDFString, type PDFObject } from 'pdf-lib';

/** PDF 裡的文字或名稱；不是文字時是空的。 */
export function textOf(value: PDFObject | undefined): string {
  if (value instanceof PDFName) return value.decodeText();
  if (!(value instanceof PDFString || value instanceof PDFHexString)) return '';
  const bytes = value.asBytes();
  // PDF 2.0 可以用 UTF-8 存。
  return (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? new TextDecoder().decode(bytes) : value.decodeText()).replace(/\0+$/, '').trim();
}
