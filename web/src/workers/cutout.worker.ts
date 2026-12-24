import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import modelUrl from '../models/u2netp.onnx?url';
import { alphaMask, MODEL_SIDE, prepareInput, type CutoutRequest, type CutoutResponse } from '../lib/cutout';
import { refineCutout } from '../lib/cutout-refine';

env.wasm.numThreads = 1;
env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };
env.logLevel = 'error';

let loading: Promise<InferenceSession> | undefined;
/** 模型只載入一次；載入失敗時，下一張再試。 */
const load = () => loading ??= InferenceSession.create(new URL(modelUrl, self.location.href).href, { executionProviders: ['wasm'] })
  .catch((error) => {
    loading = undefined;
    throw error;
  });

self.onmessage = async ({ data }: MessageEvent<CutoutRequest>) => {
  try {
    const session = await load();
    const input = new Tensor('float32', prepareInput(data.input), [1, 3, MODEL_SIDE, MODEL_SIDE]);
    const name = session.outputNames[0];
    const outputs = await session.run({ [session.inputNames[0]]: input }, [name]);
    const scores = outputs[name].data;
    if (!(scores instanceof Float32Array) || scores.length !== MODEL_SIDE ** 2) throw new Error();
    const alpha = refineCutout(data.photo, alphaMask(scores), MODEL_SIDE);
    const colors = data.photo.data;
    self.postMessage({ alpha, colors } satisfies CutoutResponse, { transfer: [alpha.buffer, colors.buffer] });
  } catch (error) {
    const message = error instanceof Error && error.message.startsWith('無法辨識')
      ? error.message : '無法去背，請檢查網路或更新瀏覽器後重試';
    self.postMessage({ error: message } satisfies CutoutResponse);
  }
};
