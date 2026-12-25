import { BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, MPEG_TS, Output } from 'mediabunny';
import { isStream } from './file-accept';

/** 換好的檔案放在記憶體，太大時瀏覽器會中斷。 */
const MAX_BYTES = 1.5 * 1024 ** 3;

/** 把 TS、MTS 裡的畫面與聲音原封不動搬到 MP4，瀏覽器才打得開。不重新壓縮，畫質不變。 */
async function unwrap(file: File): Promise<{ file: File; mute: boolean }> {
  if (file.size > MAX_BYTES) throw new Error('超過 1.5 GB，太大了。可以先用攝影機附的軟體切短。');
  const input = new Input({ source: new BlobSource(file), formats: [MPEG_TS] });
  try {
    if (!(await input.canRead())) throw new Error('不是影片，或檔案已經損壞。');
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error('讀不到畫面。可能是 MPEG-2 這種舊格式，瀏覽器不支援，請先用其他軟體轉成 H.264。');
    const audio = await input.getPrimaryAudioTrack();
    const mute = audio !== null && !(await audio.canDecode());
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
    // 描述資料可能有拍攝地點，不帶過去。
    const conversion = await Conversion.init({ input, output, tracks: 'primary', copy: { mode: 'forced' }, tags: {}, showWarnings: false });
    if (!conversion.isValid || conversion.discardedTracks.some(({ track }) => track === video)) throw new Error('影像格式不支援。');
    await conversion.execute();
    const name = `${file.name.replace(/\.[^.]+$/, '') || 'video'}.mp4`;
    return { file: new File([target.buffer!], name, { type: 'video/mp4', lastModified: file.lastModified }), mute };
  } finally {
    input.dispose();
  }
}

export interface Unwrapped {
  files: File[];
  /** 換好的檔案原本的名字。 */
  changed: string[];
  /** 換好了，但聲音的格式瀏覽器解不開。 */
  mute: string[];
  problems: string[];
}

/** 其他檔案原樣留著，順序不變；換不了的說明原因。 */
export async function unwrapStreams(files: readonly File[]): Promise<Unwrapped> {
  const ready: File[] = [];
  const changed: string[] = [];
  const mute: string[] = [];
  const problems: string[] = [];
  for (const file of files) {
    if (!isStream(file)) {
      ready.push(file);
      continue;
    }
    try {
      const done = await unwrap(file);
      ready.push(done.file);
      changed.push(file.name);
      if (done.mute) mute.push(file.name);
    } catch (failure) {
      // 元件丟出的是英文，換成看得懂的說明。
      const reason = failure instanceof Error && /[\u4e00-\u9fff]/.test(failure.message) ? failure.message : '讀不到內容，檔案可能不完整。';
      problems.push(`「${file.name}」${reason}`);
    }
  }
  return { files: ready, changed, mute, problems };
}
