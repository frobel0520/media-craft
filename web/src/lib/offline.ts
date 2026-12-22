import { useEffect, useState } from 'react';

/** 註冊離線快取，回傳是否已經可以離線使用。開發模式不註冊，避免看到舊檔。 */
export function useOfflineReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    let active = true;
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`)
      .then(() => navigator.serviceWorker.ready)
      .then(() => {
        if (active) setReady(true);
      })
      .catch(() => {
        // 隱私模式或空間不足時無法安裝，網站照常連線使用。
      });
    return () => {
      active = false;
    };
  }, []);
  return ready;
}
