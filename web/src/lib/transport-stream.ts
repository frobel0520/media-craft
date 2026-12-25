import { BlobSource, BufferTarget, Conversion, Input, MATROSKA, Mp4OutputFormat, MPEG_TS, Output } from 'mediabunny';
import { isStream, mayNeedMp4 } from './file-accept';
import { soundForCopy } from './video-audio';

/** 換好的檔案放在記憶體，太大時瀏覽器會中斷。 */
const MAX_BYTES = 1.5 * 1024 ** 3;

/** AC-3 換成其他格式時的位元率。最多是立體聲，聽不出差別。 */
const SOUND_BITRATE = 192_000;

interface Opened {
  file: File;
  changed: boolean;
  /** 聲音的格式讀不到。 */
  mute: boolean;
}

/**
 * 換成瀏覽器打得開、聽得到的 MP4。畫面原封不動搬過去，畫質不變；聲音只有 AC-3 才重新壓縮，因為多數瀏覽器與手機播不出來。
 * TS、MTS 一定要換；MKV 只有聲音是 AC-3 時才換，其餘原樣回傳。
 */
async function open(file: File, onConvert: (percent: number) => void): Promise<Opened> {
  const stream = isStream(file);
  const tooLarge = file.size > MAX_BYTES;
  if (stream && tooLarge) throw new Error('超過 1.5 GB，太大了。可以先用攝影機附的軟體切短。');
  const input = new Input({ source: new BlobSource(file), formats: [stream ? MPEG_TS : MATROSKA] });
  try {
    if (!(await input.canRead())) throw new Error('不是影片，或檔案已經損壞。');
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error('讀不到畫面。可能是 MPEG-2 這種舊格式，瀏覽器不支援，請先用其他軟體轉成 H.264。');
    const audio = await input.getPrimaryAudioTrack();
    const mute = audio !== null && !(await audio.canDecode());
    const ac3 = (await audio?.getCodec()) === 'ac3';
    if (!stream && (!ac3 || tooLarge)) return { file, changed: false, mute };

    onConvert(0);
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
    const sound = ac3 ? await soundForCopy(input, 'mp4', [], SOUND_BITRATE) : { copy: { mode: 'forced' as const } };
    // 描述資料可能有拍攝地點，不帶過去。
    const conversion = await Conversion.init({ input, output, tracks: 'primary', ...sound, tags: {}, showWarnings: false });
    if (!conversion.isValid || conversion.discardedTracks.some(({ track }) => track === video)) throw new Error('影像格式不支援。');
    conversion.onProgress = (progress) => onConvert(Math.min(99, Math.floor(progress * 100)));
    await conversion.execute();
    const name = `${file.name.replace(/\.[^.]+$/, '') || 'video'}.mp4`;
    return { file: new File([target.buffer!], name, { type: 'video/mp4', lastModified: file.lastModified }), changed: true, mute };
  } catch (error) {
    // MKV 換不了時照原本的檔案處理，由各工具說明。
    if (!stream) return { file, changed: false, mute: false };
    throw error;
  } finally {
    input.dispose();
  }
}

export interface Unwrapped {
  files: File[];
  /** 換好的檔案原本的名字。 */
  changed: string[];
  /** 聲音的格式瀏覽器解不開。 */
  mute: string[];
  problems: string[];
}

/** 其他檔案原樣留著，順序不變；換不了的說明原因。真的要換時才呼叫 `onConvert`，告訴它目前這個檔案的進度。 */
export async function unwrapStreams(files: readonly File[], onConvert: (percent: number) => void = () => {}): Promise<Unwrapped> {
  const ready: File[] = [];
  const changed: string[] = [];
  const mute: string[] = [];
  const problems: string[] = [];
  for (const file of files) {
    if (!mayNeedMp4(file)) {
      ready.push(file);
      continue;
    }
    try {
      const done = await open(file, onConvert);
      ready.push(done.file);
      if (done.changed) changed.push(file.name);
      if (done.mute) mute.push(file.name);
    } catch (failure) {
      // 元件丟出的是英文，換成看得懂的說明。
      const reason = failure instanceof Error && /[\u4e00-\u9fff]/.test(failure.message) ? failure.message : '讀不到內容，檔案可能不完整。';
      problems.push(`「${file.name}」${reason}`);
    }
  }
  return { files: ready, changed, mute, problems };
}
