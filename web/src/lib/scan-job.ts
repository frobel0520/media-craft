import type { OpenedScan, ScanRequest, ScanResponse } from '../workers/scan.worker';
import type { CopyLook } from './id-copy';
import type { CopyCard, CopyOutput } from './id-copy-render';
import type { Corners, Pixels } from './scan-detect';
import type { ScanLook } from './scan-flatten';
import type { ScanPage } from './scan-render';
import { currentWasmUrl } from './wasm-url';

type Waiting = { resolve: (value: never) => void; reject: (reason: Error) => void; onCount?: (count: number) => void };

const BROKEN = '記憶體不足，請重新整理頁面，並減少張數';

/** 背景處理掃描檔：逐一回覆每個要求，關閉後不再回覆。 */
export class ScanWorker {
  private readonly worker = new Worker(new URL('../workers/scan.worker.ts', import.meta.url), { type: 'module' });
  private readonly waiting = new Map<number, Waiting>();
  private next = 0;
  private broken = false;

  constructor() {
    this.worker.onmessage = ({ data }: MessageEvent<ScanResponse>) => {
      const asked = this.waiting.get(data.ticket);
      if (!asked) return;
      if ('count' in data) {
        asked.onCount?.(data.count);
        return;
      }
      this.waiting.delete(data.ticket);
      if ('error' in data) asked.reject(new Error(data.error));
      else asked.resolve(data.done as never);
    };
    this.worker.onerror = () => {
      this.broken = true;
      for (const { reject } of this.waiting.values()) reject(new Error(BROKEN));
      this.waiting.clear();
    };
  }

  private ask<T>(request: ScanRequest, onCount?: (count: number) => void): Promise<T> {
    if (this.broken) return Promise.reject(new Error(BROKEN));
    const ticket = ++this.next;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(ticket, { resolve, reject, onCount });
      this.worker.postMessage({ ...request, ticket });
    });
  }

  /** 讀進照片並找出紙張的四個角。 */
  open(photo: number, file: File): Promise<OpenedScan> {
    return this.ask({ type: 'open', photo, file, wasmUrl: currentWasmUrl() });
  }

  preview(photo: number, corners: Corners, look: ScanLook, longest: number): Promise<Pixels> {
    return this.ask({ type: 'preview', photo, corners, look, longest });
  }

  forget(photos: number[]): void {
    const request: ScanRequest = { type: 'forget', photos };
    this.worker.postMessage(request);
  }

  export(pages: ScanPage[], look: ScanLook, as: 'pdf' | 'jpeg', onCount: (count: number) => void): Promise<Blob[]> {
    return this.ask({ type: 'export', pages, look, as, wasmUrl: currentWasmUrl() }, onCount);
  }

  /** 證件影本。 */
  copy(cards: CopyCard[], look: CopyLook, as: CopyOutput, onCount: (count: number) => void): Promise<Blob[]> {
    return this.ask({ type: 'copy', cards, look, as, wasmUrl: currentWasmUrl() }, onCount);
  }

  close(): void {
    this.worker.terminate();
    this.waiting.clear();
  }
}
