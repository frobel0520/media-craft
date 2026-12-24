/** 處理很久時不讓螢幕休眠；手機螢幕一關，瀏覽器就會停下來。不支援時什麼都不做。回傳解除的函式。 */
export function keepAwake(): () => void {
  let released = false;
  let lock: WakeLockSentinel | null = null;
  const request = () => {
    if (released || document.visibilityState !== 'visible') return;
    void navigator.wakeLock?.request('screen').then((next) => {
      if (released) void next.release();
      else lock = next;
    }).catch(() => undefined);
  };
  request();
  // 切到別的分頁時瀏覽器會自動解除，回來要重新要求。
  document.addEventListener('visibilitychange', request);
  return () => {
    released = true;
    document.removeEventListener('visibilitychange', request);
    void lock?.release().catch(() => undefined);
  };
}
