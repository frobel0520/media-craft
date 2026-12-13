import { fillMaskedPixels, type FillRequest, type FillResponse } from '../lib/retouch-fill';

self.onmessage = ({ data }: MessageEvent<FillRequest>) => {
  try {
    const pixels = fillMaskedPixels(data);
    const response: FillResponse = { pixels };
    self.postMessage(response, { transfer: [pixels.buffer] });
  } catch (error) {
    const response: FillResponse = { error: error instanceof Error ? error.message : '無法清除物件' };
    self.postMessage(response);
  }
};
