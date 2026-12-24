/** 收下做好的檔案：下載，或交給其他工具。 */
export type Deliver = (...files: File[]) => void;

/** 下載一個檔案。 */
export function saveFile(file: File): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}
