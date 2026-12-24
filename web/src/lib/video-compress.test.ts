import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_VIDEO_BPS,
  MIN_VIDEO_BPS,
  computeCompressionPlan,
  clipLength,
  computeSourcePlan,
  computeOutputDimensions,
  drawTransformedFrame,
  detectFastFormats,
  formatDuration,
  formatTimestamp,
  getDefaultSupportedFormat,
  normalizeTrimRange,
  pickVideoFormatMime,
  sliceAudioToInterleavedPcm16,
  toRotateThenFlip,
  type VideoTransform,
} from './video-compress';

describe('video-compress format detection', () => {
  it('picks the first supported candidate MIME for a format', () => {
    const mime = pickVideoFormatMime('mkv-h264', (m) => m === 'video/x-matroska;codecs=avc1,opus');
    expect(mime).toBe('video/x-matroska;codecs=avc1,opus');
  });

  it('returns null when no candidate is supported', () => {
    expect(pickVideoFormatMime('webm-av1', () => false)).toBeNull();
  });

  it('selects the first supported format as default', () => {
    const format = getDefaultSupportedFormat((m) => m.startsWith('video/webm;codecs=vp8'));
    expect(format).toBe('webm-vp8');
  });
});

describe('clipLength', () => {
  it('counts only the kept parts', () => {
    const clip = { trimStartSec: 1, trimEndSec: 9, durationSec: 10 };
    expect(clipLength(clip)).toBe(8);
    expect(clipLength({ ...clip, kept: [{ startSec: 1, endSec: 3 }, { startSec: 8, endSec: 9 }] })).toBe(3);
  });
});

describe('computeSourcePlan', () => {
  const clip = { durationSec: 10, trimStartSec: 2, trimEndSec: 7, speed: 1, keepAudio: false, width: 1280, height: 720, fps: 0 };
  /** 指定原檔的位元率。 */
  const at = (bps: number, patch = {}) => computeSourcePlan({ ...clip, fileSizeBytes: (bps * clip.durationSec) / 8, ...patch });

  it('never goes below the source bitrate and tops up low ones by at most half', () => {
    expect(at(1_000_000).videoBitsPerSecond).toBe(1_500_000);
    // 720p 夠用的位元率約 4.15 Mbps，補到這裡為止。
    expect(at(3_500_000).videoBitsPerSecond).toBe(4_147_200);
    expect(at(12_000_000).videoBitsPerSecond).toBe(12_000_000);
    expect(at(200_000_000).videoBitsPerSecond).toBe(80_000_000);
  });

  it('estimates the size from the output length and the frames kept', () => {
    expect(at(8_000_000).estimatedBytes).toBe(5_000_000);
    expect(at(8_000_000, { speed: 0.5 }).estimatedBytes).toBe(10_000_000);
    // 加快一倍仍保留每一格，大小差不多；限制 30 fps 時只剩一半的格數。
    expect(at(8_000_000, { speed: 2 }).estimatedBytes).toBe(5_000_000);
    expect(at(8_000_000, { speed: 2, fps: 30 }).estimatedBytes).toBe(2_500_000);
    expect(at(8_000_000, { keepAudio: true })).toMatchObject({ audioBitsPerSecond: 192_000, estimatedBytes: 5_120_000 });
  });
});

describe('computeCompressionPlan', () => {
  it('calculates target bytes and bitrate from compression percentage', () => {
    // 10 MB file, 10 seconds -> 8 Mbps original; 50% target -> 5 MB -> 4 Mbps total
    const plan = computeCompressionPlan({
      fileSizeBytes: 10_000_000,
      durationSec: 10,
      trimStartSec: 0,
      trimEndSec: 10,
      speed: 1,
      targetPercent: 50,
      keepAudio: true,
    });
    expect(plan.targetPercent).toBe(50);
    expect(plan.reductionPercent).toBe(50);
    expect(plan.estimatedBytes).toBe(5_000_000);
    expect(plan.audioBitsPerSecond).toBe(128_000);
    expect(plan.videoBitsPerSecond).toBe(4_000_000 - 128_000);
  });

  it('scales estimated bytes proportionally when trimmed and adjusts bitrate for speed', () => {
    // 10 MB file, 10s total, trimmed to 5s (half clip -> 5 MB baseline), 60% target -> 3 MB
    // At 2x speed, output duration is 2.5s -> totalBps = (3_000_000 * 8) / 2.5 = 9_600_000
    const plan = computeCompressionPlan({
      fileSizeBytes: 10_000_000,
      durationSec: 10,
      trimStartSec: 2,
      trimEndSec: 7,
      speed: 2,
      targetPercent: 60,
      keepAudio: false,
    });
    expect(plan.clipDurationSec).toBe(5);
    expect(plan.outputDurationSec).toBe(2.5);
    expect(plan.estimatedBytes).toBe(3_000_000);
    expect(plan.audioBitsPerSecond).toBe(0);
    expect(plan.videoBitsPerSecond).toBe(9_600_000);
  });

  it('clamps bitrate to safe min/max bounds', () => {
    const tiny = computeCompressionPlan({
      fileSizeBytes: 50_000,
      durationSec: 120,
      trimStartSec: 0,
      trimEndSec: 120,
      speed: 1,
      targetPercent: 10,
      keepAudio: false,
    });
    expect(tiny.videoBitsPerSecond).toBe(MIN_VIDEO_BPS);

    const huge = computeCompressionPlan({
      fileSizeBytes: 500_000_000,
      durationSec: 5,
      trimStartSec: 0,
      trimEndSec: 5,
      speed: 2,
      targetPercent: 95,
      keepAudio: false,
    });
    expect(huge.videoBitsPerSecond).toBe(MAX_VIDEO_BPS);
  });
});

describe('normalizeTrimRange', () => {
  it('clamps start and end within video duration', () => {
    expect(normalizeTrimRange(-5, 999, 30)).toEqual({
      startSec: 0,
      endSec: 30,
      clipDurationSec: 30,
    });
  });

  it('enforces minimum clip span when end <= start', () => {
    const range = normalizeTrimRange(10, 8, 20);
    expect(range.startSec).toBe(10);
    expect(range.endSec).toBeCloseTo(10.2, 2);
    expect(range.clipDurationSec).toBeCloseTo(0.2, 2);
  });
});

describe('computeOutputDimensions', () => {
  it('swaps width and height for 90 and 270 degree rotations and keeps even pixels', () => {
    expect(computeOutputDimensions(1920, 1080, 0, 90)).toEqual({ width: 1080, height: 1920 });
    expect(computeOutputDimensions(1920, 1080, 720, 270)).toEqual({ width: 720, height: 1280 });
  });

  it('scales down when exceeding maxWidth and rounds to even dimensions', () => {
    expect(computeOutputDimensions(1921, 1081, 1280, 0)).toEqual({ width: 1280, height: 720 });
  });

  it('starts from the area that is kept, which is already turned', () => {
    expect(computeOutputDimensions(1920, 1080, 0, 90, { width: 608, height: 1080 })).toEqual({ width: 608, height: 1080 });
    expect(computeOutputDimensions(1920, 1080, 304, 0, { width: 608, height: 1080 })).toEqual({ width: 304, height: 540 });
  });
});

describe('drawTransformedFrame', () => {
  /** 記錄座標轉換，回答來源的某一點會畫在畫布的哪裡。 */
  function place(canvas: { width: number; height: number }, source: { width: number; height: number }, transform: VideoTransform) {
    let matrix = [1, 0, 0, 1, 0, 0];
    const apply = ([a, b, c, d, e, f]: number[]) => {
      const [A, B, C, D, E, F] = matrix;
      matrix = [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * e + C * f + E, B * e + D * f + F];
    };
    let drawn = [0, 0, 0, 0];
    drawTransformedFrame({
      canvas, save() {}, restore() {}, clearRect() {},
      translate: (x: number, y: number) => apply([1, 0, 0, 1, x, y]),
      rotate: (angle: number) => apply([Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0]),
      scale: (x: number, y: number) => apply([x, 0, 0, y, 0, 0]),
      drawImage: (_: unknown, ...box: number[]) => { drawn = box; },
    } as unknown as CanvasRenderingContext2D, null as unknown as CanvasImageSource, source, transform);
    const [x, y, width, height] = drawn;
    return (u: number, v: number) => {
      const [px, py] = [x + (u / source.width) * width, y + (v / source.height) * height];
      return [matrix[0] * px + matrix[2] * py + matrix[4], matrix[1] * px + matrix[3] * py + matrix[5]].map((value) => Math.round(value) + 0);
    };
  }
  const wide = { width: 1920, height: 1080 };

  it('fills the canvas with the kept area', () => {
    const at = place({ width: 304, height: 540 }, wide, { rotation: 0, flipH: false, flipV: false, crop: { x: 100, y: 0, width: 608, height: 1080 } });
    expect(at(100, 0)).toEqual([0, 0]);
    expect(at(708, 1080)).toEqual([304, 540]);
  });

  it('measures the area after flipping and turning', () => {
    const at = place({ width: 500, height: 400 }, wide, { rotation: 90, flipH: true, flipV: false, crop: { x: 80, y: 20, width: 500, height: 400 } });
    // 水平翻轉再右轉：來源右上角在畫面的右上角。
    expect(at(1920, 0)).toEqual([1080 - 80, 0 - 20]);
    expect(at(1900, 1000)).toEqual([0, 0]);
    expect(at(1500, 500)).toEqual([500, 400]);
  });

  it('draws the whole picture when nothing is cropped', () => {
    const at = place({ width: 540, height: 960 }, wide, { rotation: 270, flipH: false, flipV: false, crop: null });
    expect(at(1920, 0)).toEqual([0, 0]);
    expect(at(0, 1080)).toEqual([540, 960]);
  });
});

describe('sliceAudioToInterleavedPcm16', () => {
  it('slices trimmed stereo window into interleaved 16-bit PCM', () => {
    const left = new Float32Array([0, 0.5, 1, -1, 0]);
    const right = new Float32Array([0, -0.5, -1, 1, 0]);
    // sampleRate = 1 Hz -> frames [1, 3) => indices 1 and 2
    const pcm = sliceAudioToInterleavedPcm16([left, right], 1, [{ startSec: 1, endSec: 3 }]);
    expect(Array.from(pcm)).toEqual([
      Math.round(0.5 * 0x7fff),
      Math.round(-0.5 * 0x8000),
      0x7fff,
      -0x8000,
    ]);
  });

  it('joins the kept parts and fades where they meet', () => {
    const pcm = sliceAudioToInterleavedPcm16([new Float32Array(3000).fill(1)], 1000, [{ startSec: 0, endSec: 1 }, { startSec: 2, endSec: 9 }]);
    expect(pcm).toHaveLength(2000);
    expect([0, 500, 999, 1000, 1500, 1999].map((at) => pcm[at])).toEqual([0x7fff, 0x7fff, 0, 0, 0x7fff, 0x7fff]);
  });
});

describe('time formatters', () => {
  it('formats duration and timestamps cleanly', () => {
    expect(formatDuration(65)).toBe('1:05');
    expect(formatTimestamp(65.4)).toBe('1:05.4');
    expect(formatDuration(-1)).toBe('0:00');
  });
});

describe('toRotateThenFlip', () => {
  type Matrix = [number, number, number, number];
  const multiply = ([a, b, c, d]: Matrix, [e, f, g, h]: Matrix): Matrix => [a * e + b * g, a * f + b * h, c * e + d * g, c * f + d * h];
  const rotate = (degrees: number): Matrix => {
    const cos = Math.round(Math.cos((degrees * Math.PI) / 180));
    const sin = Math.round(Math.sin((degrees * Math.PI) / 180));
    return [cos, -sin, sin, cos];
  };
  const scale = (x: boolean, y: boolean): Matrix => [x ? -1 : 1, 0, 0, y ? -1 : 1];

  it('matches the preview for every rotation and flip', () => {
    for (const rotation of [0, 90, 180, 270] as const) {
      for (const flipH of [false, true]) {
        for (const flipV of [false, true]) {
          const engine = toRotateThenFlip(rotation, flipH, flipV);
          const preview = multiply(rotate(rotation), scale(flipH, flipV));
          expect(multiply(scale(engine.flip, false), rotate(engine.rotate)).map((v) => v + 0)).toEqual(preview.map((v) => v + 0));
        }
      }
    }
  });
});

describe('detectFastFormats', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns nothing without WebCodecs', async () => {
    expect((await detectFastFormats()).size).toBe(0);
  });

  it('keeps only codecs the browser can encode and survives a rejected query', async () => {
    vi.stubGlobal('VideoDecoder', class {});
    vi.stubGlobal('VideoEncoder', {
      isConfigSupported: async ({ codec }: { codec: string }) => {
        if (codec.startsWith('av01')) throw new TypeError('unknown codec');
        return { supported: codec.startsWith('avc1') };
      },
    });
    expect([...(await detectFastFormats())]).toEqual(['mp4-h264', 'mkv-h264']);
  });
});
