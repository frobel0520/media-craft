/// <reference lib="webworker" />

import { errorMessage } from '../lib/error-message';
import { type Mp3Stream, MediaWasmEngine } from '../lib/wasm-client';

/** 先送 `open`，再依序送每段聲音（先放完左聲道再放右聲道），最後送 `finish`。每個要求都有一個回覆。 */
export type Mp3Request =
  | { type: 'open'; wasmUrl: string; sampleRate: number; kbps: number; channels: number }
  | { type: 'add'; planes: Float32Array<ArrayBuffer> }
  | { type: 'finish' };
export type Mp3Response = { delay: number } | { frames: Uint8Array } | { error: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let stream: Promise<Mp3Stream>;

async function open({ wasmUrl, sampleRate, kbps, channels }: Extract<Mp3Request, { type: 'open' }>): Promise<Mp3Stream> {
  const opened = (await MediaWasmEngine.load(wasmUrl)).openMp3(sampleRate, kbps, channels);
  if (!opened) throw new Error('MP3 沒有這種取樣率或音質');
  return opened;
}

ctx.onmessage = async ({ data }: MessageEvent<Mp3Request>) => {
  const post = (message: Mp3Response, transfer: Transferable[] = []) => ctx.postMessage(message, transfer);
  try {
    if (data.type === 'open') {
      stream = open(data);
      post({ delay: (await stream).delay });
      return;
    }
    const mp3 = await stream;
    const frames = data.type === 'add' ? mp3.add(data.planes) : mp3.finish();
    post({ frames }, [frames.buffer]);
  } catch (failure) {
    post({ error: errorMessage(failure, '無法輸出 MP3') });
  }
};
