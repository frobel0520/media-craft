import { useEffect, useRef } from 'react';
import { createThumbnail } from '../lib/image-thumbnail';
import { LazyThumbnail } from './SortableCards';

/** 圖片檔的縮圖，捲到了才解碼。 */
export function FileThumbnail({ file, name = file.name }: { file: File; name?: string }) {
  // 網址用完要釋放。
  const url = useRef<string | null>(null);
  useEffect(() => () => { if (url.current) URL.revokeObjectURL(url.current); }, []);
  return <LazyThumbnail name={name} load={async (isWanted) => {
    url.current = await createThumbnail(file, isWanted);
    return url.current;
  }} />;
}
