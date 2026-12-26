import { useEffect, useState } from 'react';
import { useDrawableUrl } from '../lib/drawable-url';
import type { ImageTask } from '../types';

/** 讀出一張圖片來預覽。 */
export function useTaskPicture({ file, previewUrl }: ImageTask): { image: HTMLImageElement | null; error: string | null } {
  const { url, error } = useDrawableUrl(file, previewUrl);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!url) return;
    let stopped = false;
    const next = new Image();
    next.src = url;
    next.decode().then(() => !stopped && setImage(next), () => !stopped && setFailed(true));
    return () => { stopped = true; };
  }, [url]);
  return { image, error: error ?? (failed ? '這張圖片無法預覽' : null) };
}
