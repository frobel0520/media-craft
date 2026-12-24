/** 副檔名跟著實際存成的格式，瀏覽器改存別的格式時才不會寫錯。 */
export function editedName(name: string, type: string, suffix: string): string {
  const extension = { 'image/jpeg': 'jpg', 'image/webp': 'webp' }[type] ?? 'png';
  return `${name.replace(/\.[^.]+$/, '') || 'image'}-${suffix}.${extension}`;
}
