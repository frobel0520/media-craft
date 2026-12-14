import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import modelUrl from '../models/u2netp.onnx?url';
import { alphaMask, MODEL_SIDE, prepareInput, type CutoutResponse } from '../lib/cutout';

env.wasm.numThreads = 1;
env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };
env.logLevel = 'error';

self.onmessage = async ({ data }: MessageEvent<Uint8ClampedArray>) => {
  try {
    const session = await InferenceSession.create(new URL(modelUrl, self.location.href).href, {
      executionProviders: ['wasm'],
    });
    const input = new Tensor('float32', prepareInput(data), [1, 3, MODEL_SIDE, MODEL_SIDE]);
    const name = session.outputNames[0];
    const outputs = await session.run({ [session.inputNames[0]]: input }, [name]);
    const scores = outputs[name].data;
    if (!(scores instanceof Float32Array) || scores.length !== MODEL_SIDE ** 2) throw new Error();
    const alpha = alphaMask(scores);
    self.postMessage({ alpha } satisfies CutoutResponse, { transfer: [alpha.buffer] });
  } catch (error) {
    const message = error instanceof Error && error.message.startsWith('無法辨識')
      ? error.message : '去背引擎載入或執行失敗，請檢查網路並使用支援 WASM SIMD 的瀏覽器重試';
    self.postMessage({ error: message } satisfies CutoutResponse);
  }
};
