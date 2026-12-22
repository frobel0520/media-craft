const TAG_LABELS: Record<string, string> = {
  GPS: '拍攝地點',
  Camera: '相機',
  DateTime: '拍攝時間',
  tIME: '修改時間',
  Software: '編輯軟體',
  COMMENT: '註解',
  eXIf: 'EXIF',
  ICC: '色彩描述檔',
  ICCP: '色彩描述檔',
  iCCP: '色彩描述檔',
};

/** 把檔案裡找到的中繼資料名稱換成看得懂的說法。 */
export function describeTags(tags: readonly string[]): string {
  return [...new Set(tags.map((tag) => TAG_LABELS[tag] ?? tag))].join('、');
}
