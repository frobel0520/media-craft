/** 打開 PDF 時知道的：有沒有數位簽章，有沒有可以填寫的欄位。 */
export interface FormTraits { name: string; signed: boolean; hasForm: boolean }

const nameOf = (files: readonly FormTraits[]) => (files.length > 1 ? `${files.length} 份 PDF ` : `${files[0]!.name} `);

/** 頁面放進新的檔案後，欄位與簽章會變成什麼。 */
export function FormNote({ files }: { files: readonly FormTraits[] }) {
  const signed = files.filter((file) => file.signed);
  // 簽章也是一種欄位，說過的不用再說一次。
  const forms = files.filter((file) => file.hasForm && !file.signed);
  if (!signed.length && !forms.length) return null;
  return (
    <p className="alert alert--note">
      {signed.length > 0 && `${nameOf(signed)}有數位簽章，放進新的檔案後會失效，只剩下圖樣。`}
      {forms.length > 0 && `${nameOf(forms)}有可以填寫的欄位，填好的內容會固定在頁面上，不能再改。`}
    </p>
  );
}
