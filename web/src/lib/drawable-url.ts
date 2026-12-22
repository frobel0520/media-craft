import { useEffect, useState } from 'react';
import { isSvgFile, rasterizeSvg } from './rasterize-svg';

/**
 * 可以量尺寸、也可以畫到畫布上的圖片網址。
 * SVG 沒寫寬高時，各瀏覽器給 <img> 的尺寸不同，所以先畫成 PNG，範圍才會和輸出一致。
 */
export function useDrawableUrl(file: File, previewUrl: string): { url: string | null; error: string | null } {
  const svg = isSvgFile(file);
  const [drawn, setDrawn] = useState<{ url: string | null; error: string | null }>({ url: null, error: null });
  useEffect(() => {
    if (!svg) return;
    let stopped = false;
    let url: string | null = null;
    rasterizeSvg(file).then((png) => {
      if (stopped) return;
      url = URL.createObjectURL(new Blob([png], { type: 'image/png' }));
      setDrawn({ url, error: null });
    }, (failure: Error) => {
      if (!stopped) setDrawn({ url: null, error: failure.message });
    });
    return () => {
      stopped = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file, svg]);
  return svg ? drawn : { url: previewUrl, error: null };
}
