import { BlobSource, BufferTarget, EncodedPacketSink, EncodedPacket, EncodedVideoPacketSource, Input, MP4, MpegTsOutputFormat, Output } from 'mediabunny';
import { expect, it, vi } from 'vitest';
import { unwrapStreams } from './transport-stream';

/** 只有開頭設定、沒有真的畫面資料的 H.264，足夠檢查搬移的過程。 */
const SPS = [0x67, 0x42, 0xc0, 0x0a, 0xd9, 0x04, 0x26, 0xc0, 0x44, 0x00, 0x00, 0x03, 0x00, 0x04, 0x00, 0x00, 0x03, 0x00, 0xf0, 0x3c, 0x48, 0x99, 0x20];
const PPS = [0x68, 0xcb, 0x83, 0xcb, 0x20];
const START = [0, 0, 0, 1];

async function stream(name: string): Promise<File> {
  const target = new BufferTarget();
  const output = new Output({ format: new MpegTsOutputFormat(), target });
  const source = new EncodedVideoPacketSource('avc');
  output.addVideoTrack(source);
  await output.start();
  for (let index = 0; index < 6; index++) {
    const key = index % 3 === 0;
    const data = new Uint8Array([...(key ? [...START, ...SPS, ...START, ...PPS] : []), ...START, key ? 0x65 : 0x41, 0x88, 0x84, index + 1, 0x7f]);
    await source.add(new EncodedPacket(data, key ? 'key' : 'delta', index / 30, 1 / 30), { decoderConfig: { codec: 'avc1.42c00a', codedWidth: 64, codedHeight: 64 } });
  }
  await output.finalize();
  return new File([target.buffer!], name, { type: 'video/mp2t', lastModified: 123 });
}

it('moves the packets to an MP4 file without touching them, and leaves other files alone', async () => {
  const photo = new File(['x'], 'photo.mp4', { type: 'video/mp4' });
  const { files, changed, problems } = await unwrapStreams([photo, await stream('家庭.旅遊.MTS')]);
  expect([changed, problems]).toEqual([['家庭.旅遊.MTS'], []]);
  expect(files[0]).toBe(photo);
  expect(files[1]).toMatchObject({ name: '家庭.旅遊.mp4', type: 'video/mp4', lastModified: 123 });

  const input = new Input({ source: new BlobSource(files[1]!), formats: [MP4] });
  const track = (await input.getPrimaryVideoTrack())!;
  const packets = [];
  for await (const packet of new EncodedPacketSink(track).packets()) packets.push(packet);
  expect(packets.map(({ type }) => type)).toEqual(['key', 'delta', 'delta', 'key', 'delta', 'delta']);
  // 時間從 0 開始。
  expect(packets[0]!.timestamp).toBeCloseTo(0);
  expect(packets[5]!.timestamp).toBeCloseTo(5 / 30, 3);
  // 開頭碼換成長度，內容不變；前面多一小段分隔用的標記。
  expect([...packets[4]!.data.slice(-9)]).toEqual([0, 0, 0, 5, 0x41, 0x88, 0x84, 5, 0x7f]);
});

it('says what is wrong with a file it cannot use, and still returns the others', async () => {
  // 副檔名相同的程式碼檔。
  const { files, problems } = await unwrapStreams([new File(['export const a = 1;'], 'index.ts'), await stream('ok.ts')]);
  expect(files.map(({ name }) => name)).toEqual(['ok.mp4']);
  expect(problems).toEqual(['「index.ts」不是影片，或檔案已經損壞。']);
  const huge = Object.defineProperty(new File(['x'], 'huge.m2ts'), 'size', { value: 2 * 1024 ** 3 });
  expect((await unwrapStreams([huge])).problems[0]).toMatch(/^「huge\.m2ts」超過 1\.5 GB/);
});

it('returns an MKV file as it is unless its sound has to change', async () => {
  const movie = new File(['not really a movie'], 'movie.mkv', { type: 'video/x-matroska' });
  const onConvert = vi.fn();
  expect(await unwrapStreams([movie], onConvert)).toEqual({ files: [movie], changed: [], mute: [], problems: [] });
  expect(onConvert).not.toHaveBeenCalled();
});
