import { isAi } from './file-accept';

/** 把 AI 檔換成 PDF，內容不變；PDF 的標記可能不在最前面，但一定在開頭這一段。其他檔案原樣留著。 */
export async function openAis(files: readonly File[]): Promise<{ files: File[]; problems: string[] }> {
  const ready: File[] = [];
  const problems: string[] = [];
  for (const file of files) {
    if (!isAi(file)) ready.push(file);
    else if (new TextDecoder('latin1').decode(await file.slice(0, 1024).arrayBuffer()).includes('%PDF-')) {
      ready.push(new File([file], file.name.replace(/(\.ai)?$/i, '.pdf'), { type: 'application/pdf', lastModified: file.lastModified }));
    } else problems.push(`「${file.name}」裡面沒有 PDF，打不開。在 Illustrator 存檔時勾選「建立 PDF 相容檔案」再試一次。`);
  }
  return { files: ready, problems };
}
