import type { ClipTrim } from './video-merge-plan';
import type { VideoInfo } from './video-problem';

/** 影像資料能不能原封不動接到別部影片後面，取決於這些規格。 */
export interface CopySpec {
  extension: 'mp4' | 'webm';
  /** 影像的完整解碼設定；兩部的內容一樣才能接。 */
  video: string;
  /** 聲音的完整解碼設定；null 是有聲音，但不能直接接。 */
  audio: string | null;
}

export interface CopyClip {
  info: VideoInfo;
  trim: ClipTrim | null;
  /** null 是影像不能直接接。 */
  copy: CopySpec | null;
}

/** 不能直接接合時，說明是哪一部、為什麼；可以時回傳 null。 */
export function describeCopyProblem(clips: readonly CopyClip[], keepAudio: boolean): string | null {
  const first = clips[0];
  if (!first) return null;
  for (const [index, { info, trim, copy }] of clips.entries()) {
    const problem = (reason: string) => `第 ${index + 1} 部${reason}，要重新壓縮`;
    // 剪過的影片要從前一個完整影格解起，直接接會把剪掉的內容留在檔案裡。
    if (trim) return problem('剪過頭尾');
    if (info.width !== first.info.width || info.height !== first.info.height) return problem('的尺寸和第 1 部不同');
    if (!copy) return problem('的影像不能直接接合');
    if (copy.video !== first.copy!.video || copy.extension !== first.copy!.extension) return problem('的影像規格和第 1 部不同');
    if (!keepAudio) continue;
    if (info.hasAudio !== first.info.hasAudio) return problem(info.hasAudio ? '有聲音，第 1 部沒有' : '沒有聲音');
    if (!info.hasAudio) continue;
    if (copy.audio === null) return problem('的聲音不能直接接合');
    if (copy.audio !== first.copy!.audio) return problem('的聲音規格和第 1 部不同');
  }
  return null;
}

/**
 * 第一格是不是可以獨立開始解碼的完整影格。有些影片的第一格只有接在自己前面的內容後面才正確，
 * 接到別部影片後面就會花掉。資料裡每一段前面都有長度，長度占幾個位元組寫在解碼設定裡。
 */
export function startsIndependently(codec: 'avc' | 'hevc', description: Uint8Array, data: Uint8Array): boolean {
  const lengthSize = ((description[codec === 'avc' ? 4 : 21] ?? 3) & 3) + 1;
  for (let offset = 0; offset + lengthSize < data.length;) {
    let length = 0;
    for (let index = 0; index < lengthSize; index++) length = length * 256 + data[offset + index]!;
    const header = data[offset + lengthSize]!;
    const type = codec === 'avc' ? header & 0x1f : (header >> 1) & 0x3f;
    if (codec === 'avc' ? type >= 1 && type <= 5 : type < 32) return codec === 'avc' ? type === 5 : type === 19 || type === 20;
    offset += lengthSize + length;
  }
  return false;
}

/**
 * 決定每段聲音放在哪裡。每部的第一段緊接在前一部後面，誤差不超過半段（約 0.01 秒），
 * 之後照原本的間隔；重新對齊畫面，所以誤差不會越接越大。
 */
export class AudioSplicer {
  private end = 0;
  private shift: number | null = null;
  private previous = 0;

  /** 換下一部。 */
  begin(): void {
    this.shift = null;
    this.previous = 0;
  }

  /** `at` 是這段對齊畫面的時間。回傳實際要放的時間；和前一部重疊太多時回傳 null，不放這段。 */
  place(at: number, duration: number): number | null {
    if (this.shift === null) {
      const overlap = this.end - at;
      if (overlap > duration / 2) return null;
      this.shift = overlap >= -duration / 2 ? overlap : 0;
    }
    const placed = at + this.shift;
    // 最後一段常標得比較短，但解碼後仍是完整的一段；照標示的算，接很多部時聲音會越來越晚。
    this.end = placed + Math.max(duration, this.previous);
    this.previous = duration;
    return placed;
  }
}
