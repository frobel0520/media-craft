// jsdom 沒有實作對話框的開關，補上最基本的行為：開啟時看得到，關閉後消失。
if (typeof HTMLDialogElement !== 'undefined') {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.open = false; };
}

// jsdom 沒有版面，視為所有東西都在畫面上。
if (typeof window !== 'undefined') {
  window.IntersectionObserver ??= class {
    constructor(private readonly notify: IntersectionObserverCallback) {}
    observe() {
      this.notify([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
  } as unknown as typeof IntersectionObserver;
}

// 同樣的理由，畫面測試等東西出現的時間從 1 秒放寬到 10 秒。
if (typeof document !== 'undefined') (await import('@testing-library/dom')).configure({ asyncUtilTimeout: 10_000 });
