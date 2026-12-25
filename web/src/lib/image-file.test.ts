import { describe, expect, it } from 'vitest';
import { computeCropRect, explainLargerImage, formatOutputFileName, isAcceptedImageFile, planOutput } from './image-file';

describe('image workbench file selection', () => {
  it('accepts image MIME types reported by the browser', () => {
    expect(isAcceptedImageFile({ name: 'example', type: 'image/png' })).toBe(true);
  });

  it('retains the known-suffix fallback when MIME is absent', () => {
    expect(isAcceptedImageFile({ name: 'sample.AVIF', type: '' })).toBe(true);
    expect(isAcceptedImageFile({ name: 'sample.ICO', type: 'application/octet-stream' })).toBe(true);
  });

  it('rejects unknown files with a non-image MIME type', () => {
    expect(isAcceptedImageFile({ name: 'sample.png.txt', type: 'text/plain' })).toBe(false);
    expect(isAcceptedImageFile({ name: 'clip.mp4', type: 'video/mp4' })).toBe(false);
  });
});

it('does not suggest reducing the colours when that is already done', () => {
  expect(explainLargerImage('image/png', false)).toContain('減少顏色');
  expect(explainLargerImage('image/png', true)).toBe('比原檔大：照片不適合存成 PNG，想縮小請改選 WebP 或 JPEG。');
  expect(explainLargerImage('image/webp', false, true)).toContain('無損的 WebP');
});

describe('computeCropRect', () => {
  it('returns full dimensions for original ratio', () => {
    expect(computeCropRect(1600, 900, 'original')).toEqual({ sx: 0, sy: 0, sw: 1600, sh: 900 });
  });

  it('crops horizontally centered for 1:1 from landscape image', () => {
    expect(computeCropRect(1600, 900, '1:1')).toEqual({ sx: 350, sy: 0, sw: 900, sh: 900 });
  });

  it('crops vertically centered for 16:9 from square image', () => {
    expect(computeCropRect(1600, 1600, '16:9')).toEqual({ sx: 0, sy: 350, sw: 1600, sh: 900 });
  });
});

describe('planOutput', () => {
  const base = { cropRatio: 'original', rotate: 0, sizeMode: 'original', sizeValue: 0, outputFormat: 'image/webp' } as const;
  const size = (options: Partial<Parameters<typeof planOutput>[2]>, enlarge?: boolean) => {
    const { width, height } = planOutput(4000, 3000, { ...base, ...options }, { enlarge });
    return [width, height];
  };

  it.each([
    [{}, [4000, 3000]],
    [{ sizeMode: 'longest', sizeValue: 2000 }, [2000, 1500]],
    [{ sizeMode: 'width', sizeValue: 1000 }, [1000, 750]],
    [{ sizeMode: 'height', sizeValue: 600 }, [800, 600]],
    [{ sizeMode: 'percent', sizeValue: 25 }, [1000, 750]],
    [{ sizeMode: 'width', sizeValue: 9000 }, [4000, 3000]],
  ] as const)('%j', (options, expected) => expect(size(options)).toEqual(expected));

  it('measures the rotated and cropped picture', () => {
    expect(size({ rotate: 90, sizeMode: 'width', sizeValue: 1500 })).toEqual([1500, 2000]);
    expect(size({ cropRatio: '1:1', sizeMode: 'longest', sizeValue: 500 })).toEqual([500, 500]);
  });

  it('uses the selected area instead of the shared ratio', () => {
    const crop = { angle: 0, x: 0.25, y: 0.1, width: 0.5, height: 0.2, preset: 'free' } as const;
    expect(planOutput(4000, 3000, { ...base, cropRatio: '1:1', sizeMode: 'width', sizeValue: 1000 }, { crop }))
      .toEqual({ crop: { sx: 1000, sy: 300, sw: 2000, sh: 600 }, tilt: null, rotated: false, width: 1000, height: 300 });
  });

  it('gives ID photos their exact size without stretching', () => {
    // 同一個選取套到直橫不同的圖片時，比例會跑掉，要在範圍裡重新取。
    const crop = { angle: 0, x: 0, y: 0, width: 1, height: 1, preset: 'id-2in' } as const;
    const plan = planOutput(4000, 3000, { ...base, sizeMode: 'width', sizeValue: 50 }, { crop });
    expect([plan.width, plan.height]).toEqual([413, 531]);
    expect(plan.crop.sw / plan.crop.sh).toBeCloseTo(413 / 531, 3);
    const turned = planOutput(100, 80, { ...base, rotate: 90 }, { crop });
    expect([turned.width, turned.height]).toEqual([531, 413]);
  });

  it('measures the crop inside the straightened picture', () => {
    const crop = { angle: 10, x: 0, y: 0, width: 1, height: 0.5, preset: 'free' } as const;
    const plan = planOutput(4000, 3000, base, { crop });
    expect(plan.tilt).toEqual({ angle: 10, from: { width: 4000, height: 3000 }, to: { width: 3286, height: 2464 } });
    expect([plan.width, plan.height]).toEqual([3286, 1232]);
  });

  it('enlarges only when asked and keeps icons within 256 px', () => {
    expect(size({ sizeMode: 'width', sizeValue: 8000 }, true)).toEqual([8000, 6000]);
    expect(size({ outputFormat: 'image/x-icon' })).toEqual([256, 192]);
  });
});

describe('formatOutputFileName', () => {
  it('preserves literal template and replacement syntax from the original file name', () => {
    expect(
      formatOutputFileName('summer{index}$&$$.jpg', 'webp', '{name}-{index}', {
        width: 1280,
        height: 720,
        index: 3,
      }),
    ).toBe('summer{index}$&$$-03.webp');
  });

  it('expands template placeholders and pads index', () => {
    expect(
      formatOutputFileName('holiday.jpg', 'webp', '{name}_{width}x{height}_{index}', {
        width: 1280,
        height: 720,
        index: 3,
      }),
    ).toBe('holiday_1280x720_03.webp');
  });

  it('sanitizes path traversal and unsafe filename characters', () => {
    expect(
      formatOutputFileName('photo.png', 'jpg', '../{name}:v1', {
        width: 800,
        height: 600,
      }),
    ).toBe('-photo-v1.jpg');
  });
});
