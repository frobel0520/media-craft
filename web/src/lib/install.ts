import { useSyncExternalStore } from 'react';

/** Chrome 與 Edge 判斷網站可以安裝時送出；其他瀏覽器沒有。 */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** `prompt`：按一下就能安裝。`ios`：只能由使用者自己加入主畫面。`none`：已經裝好，或這個瀏覽器沒有辦法。 */
export type InstallWay = 'prompt' | 'ios' | 'none';

let offer: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();

function setOffer(next: InstallPromptEvent | null) {
  offer = next;
  for (const listener of listeners) listener();
}

// 事件可能比畫面更早出現，所以載入時就開始聽。
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    setOffer(event as InstallPromptEvent);
  });
  window.addEventListener('appinstalled', () => setOffer(null));
}

function currentWay(): InstallWay {
  // 只有 iPhone 與 iPad 有這個屬性，從主畫面打開時是 true。
  const { standalone } = navigator as Navigator & { standalone?: boolean };
  if (standalone || window.matchMedia?.('(display-mode: standalone)').matches) return 'none';
  if (offer) return 'prompt';
  return standalone === false ? 'ios' : 'none';
}

export function useInstallWay(): InstallWay {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, currentWay);
}

/** 顯示瀏覽器的安裝視窗。同一個事件只能用一次，拒絕後要等瀏覽器再送一次。 */
export async function install(): Promise<void> {
  const current = offer;
  setOffer(null);
  await current?.prompt();
}
