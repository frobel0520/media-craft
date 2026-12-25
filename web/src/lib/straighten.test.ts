import { describe, expect, it } from 'vitest';
import { angleLabel, coverZoom, findTilt, straightenedSize } from './straighten';

/** 歪了 tilt 度的測試畫面；color 決定還沒歪之前每一點的亮度。 */
function picture(tilt: number, color: (x: number, y: number) => number, width = 640, height = 420): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  const [sin, cos] = [Math.sin((tilt * Math.PI) / 180), Math.cos((tilt * Math.PI) / 180)];
  const shade = (x: number, y: number) => color(x * cos + y * sin, y * cos - x * sin);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [px, py] = [x - width / 2, y - height / 2];
      const value = (shade(px, py) + shade(px + 0.5, py) + shade(px, py + 0.5) + shade(px + 0.5, py + 0.5)) / 4;
      data.set([value, value, value, 255], (y * width + x) * 4);
    }
  }
  return { data, width, height, colorSpace: 'srgb' } as ImageData;
}

/** 固定的雜訊，每次結果相同。 */
const noise = (x: number, y: number) => {
  const value = Math.sin(Math.floor(x) * 12.9898 + Math.floor(y) * 78.233) * 43758.5453;
  return (value - Math.floor(value)) * 24;
};

const horizon = (x: number, y: number) => (y < 20 ? 200 : 90) + noise(x, y);
const windows = (x: number, y: number) => ((((x % 60) + 60) % 60 < 34 && ((y % 80) + 80) % 80 < 46) ? 60 : 190) + noise(x, y);
const lines = (x: number, y: number) => (((y % 24) + 24) % 24 < 9 && Math.sin(x * 0.9) > -0.2 ? 30 : 245);

describe('straightenedSize', () => {
  it('keeps the shape and never shows an empty corner', () => {
    expect(straightenedSize({ width: 4000, height: 3000 }, 0)).toEqual({ width: 4000, height: 3000 });
    for (const from of [{ width: 4000, height: 3000 }, { width: 900, height: 1600 }, { width: 500, height: 500 }]) {
      for (const angle of [0.1, -3, 12.5, 45, -45]) {
        const to = straightenedSize(from, angle);
        expect(to.width / to.height).toBeCloseTo(from.width / from.height, 1);
        const [sin, cos] = [Math.sin((angle * Math.PI) / 180), Math.cos((angle * Math.PI) / 180)];
        for (const [x, y] of [[to.width / 2, to.height / 2], [to.width / 2, -to.height / 2]]) {
          // 把角落轉回原圖的座標，要留在圖片裡。
          expect(Math.abs(x * cos + y * sin)).toBeLessThan(from.width / 2);
          expect(Math.abs(y * cos - x * sin)).toBeLessThan(from.height / 2);
        }
      }
    }
    expect(straightenedSize({ width: 2, height: 2 }, 45)).toEqual({ width: 1, height: 1 });
    expect(coverZoom({ width: 100, height: 100 }, 45)).toBeCloseTo(Math.SQRT2, 6);
  });
});

describe('findTilt', () => {
  it.each([
    ['海平面', horizon, 2.6], ['海平面', horizon, -7.3], ['窗戶', windows, 4.2], ['窗戶', windows, -1.1], ['文件', lines, 9.5],
  ])('%s 歪了，轉回來', (_name, color, tilt) => {
    expect(findTilt(picture(tilt, color))).toBeCloseTo(-tilt, 0);
    expect(Math.abs(findTilt(picture(tilt, color))! + tilt)).toBeLessThanOrEqual(0.2);
  });

  it('leaves a straight picture alone', () => expect(Math.abs(findTilt(picture(0, windows))!)).toBeLessThanOrEqual(0.1));

  it('says so when there is nothing to line up', () => {
    expect(findTilt(picture(0, () => 128))).toBeNull();
    expect(findTilt(picture(0, (x, y) => noise(x, y) * 8))).toBeNull();
    expect(findTilt(picture(0, (x, y) => (Math.hypot(x, y) % 50 < 25 ? 40 : 220)))).toBeNull();
    expect(findTilt(picture(3, windows, 2, 2))).toBeNull();
  });
});

it('names the direction', () => expect([angleLabel(0), angleLabel(3.5), angleLabel(-2)]).toEqual(['0°', '向右 3.5°', '向左 2°']));
