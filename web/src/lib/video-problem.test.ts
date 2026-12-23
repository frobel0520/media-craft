import { describe, expect, it } from 'vitest';
import { describeVideoProblem, type VideoInfo } from './video-problem';

const info = (patch: Partial<VideoInfo>): VideoInfo => ({ codec: 'hevc', decodable: false, hasAudio: true, audioDecodable: true, width: 1920, height: 1080, durationSec: 5, ...patch });

describe('describeVideoProblem', () => {
  it('tells iPhone users what to do about HEVC, and mentions audio only when there is some', () => {
    const { message, canTranscode } = describeVideoProblem(info({}));
    expect(canTranscode).toBe(false);
    expect(message).toMatch(/HEVC（H\.265）.*最相容.*取出音訊/);
    expect(describeVideoProblem(info({ hasAudio: false })).message).not.toContain('取出音訊');
  });

  it('names other codecs, and still makes sense when the codec is unknown', () => {
    expect(describeVideoProblem(info({ codec: 'prores' })).message).toMatch(/^這部影片的影像是 ProRes，這個瀏覽器不支援/);
    expect(describeVideoProblem(info({ codec: null })).message).toMatch(/^這部影片的影像格式，這個瀏覽器不支援/);
  });

  it('separates files without a picture from unreadable ones', () => {
    expect(describeVideoProblem(info({ codec: undefined })).message).toContain('沒有影像');
    expect(describeVideoProblem(null).message).toContain('讀不到');
  });

  it('keeps transcoding available when only the preview fails', () => {
    expect(describeVideoProblem(info({ codec: 'avc', decodable: true })).canTranscode).toBe(true);
  });
});
