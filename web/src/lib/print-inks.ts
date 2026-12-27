import url from 'pdfjs-dist/iccs/CGATS001Compat-v2-micro.icc?url';

/** 沒有附描述檔的 CMYK 用這一份，是一般彩色印刷的顏色；pdf.js 附的，CC0 授權。 */
export async function loadInks(): Promise<Uint8Array<ArrayBuffer>> {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error('工具載入失敗，請檢查網路後再試一次。');
  return new Uint8Array(await answer.arrayBuffer());
}
