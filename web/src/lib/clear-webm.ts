/** 依檔案上限算出位元率；各瀏覽器實際用掉的不一樣，太大就調低重做。 */
export async function fitBitrate(maxBytes: number, seconds: number, encode: (bitrate: number) => Promise<ArrayBuffer>): Promise<ArrayBuffer> {
  let bitrate = (maxBytes * 8 * 0.8) / seconds;
  for (let attempt = 0; attempt < 5; attempt++) {
    const file = await encode(Math.round(bitrate));
    if (file.byteLength <= maxBytes) return file;
    bitrate *= Math.min(0.7, (maxBytes / file.byteLength) * 0.9);
  }
  throw new Error('畫面太複雜，檔案超過上限');
}

/** 把畫面做成背景透明的 WebM（VP9），沒有聲音。 */
export async function encodeClearWebm(frames: readonly ImageData[], seconds: number, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const { BufferTarget, canEncodeVideo, CanvasSource, Output, WebMOutputFormat } = await import('mediabunny');
  const { width, height } = frames[0]!;
  if (!(await canEncodeVideo('vp9', { width, height }))) throw new Error('這個瀏覽器無法輸出 WebM，請改用 Chrome、Edge 或 Firefox');
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d')!;
  return new Uint8Array(await fitBitrate(maxBytes, seconds, async (bitrate) => {
    const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
    const source = new CanvasSource(canvas, { codec: 'vp9', bitrate, alpha: 'keep', keyFrameInterval: seconds + 1 });
    output.addVideoTrack(source, { frameRate: frames.length / seconds });
    await output.start();
    try {
      for (const [index, frame] of frames.entries()) {
        signal?.throwIfAborted();
        ctx.putImageData(frame, 0, 0);
        await source.add((index * seconds) / frames.length, seconds / frames.length);
      }
      await output.finalize();
    } catch (failure) {
      await output.cancel();
      throw failure;
    }
    return output.target.buffer!;
  }));
}
