import { ACROSS, keyMath, keyPixels, LUMA, NEAR_GAIN, type KeySettings } from './chroma-key';
import { GlFilter } from './gl-filter';

const decimal = (value: number) => value.toFixed(4);

/** 和 `keyPixels` 的算法一樣。`shape` 是 scale、low、high、spill；`key` 的第四個是亮度；`pixel` 是一個像素的寬與高。 */
const filter = new GlFilter(`
uniform vec4 key;
uniform vec3 chroma;
uniform vec4 shape;
uniform vec3 pixel;
const vec3 LUMA = vec3(${LUMA.map(decimal).join(', ')});
float tintOf(vec3 color) {
  return max(0.0, dot(color - dot(color, LUMA), chroma) * shape.x);
}
float amountOf(vec3 color) {
  float luma = dot(color, LUMA);
  float along = tintOf(color);
  vec3 across = color - luma - along * chroma;
  return along > 0.0 ? max(0.0, min(along - ${decimal(ACROSS)} * sqrt(dot(across, across) * shape.x), luma / key.w)) : 0.0;
}
float shareOf(float amount) {
  return clamp((amount - shape.y) / max(0.0001, shape.z - shape.y), 0.0, 1.0);
}
void main() {
  vec4 seen = texture2D(picture, at);
  float mean = 0.0;
  float near = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 step = vec2(float(x), float(y));
      float amount = amountOf(texture2D(picture, at + step * pixel.xy).rgb);
      mean += amount * (2.0 - abs(step.x)) * (2.0 - abs(step.y)) / 16.0;
      near += shareOf(amount);
    }
  }
  for (int side = -1; side <= 1; side += 2) {
    near += shareOf(amountOf(texture2D(picture, at + vec2(float(side) * 2.0 * pixel.x, 0.0)).rgb));
    near += shareOf(amountOf(texture2D(picture, at + vec2(0.0, float(side) * 2.0 * pixel.y)).rgb));
  }
  float share = shareOf(mean);
  if (share >= 1.0) {
    gl_FragColor = vec4(0.0);
    return;
  }
  vec3 clean = clamp((seen.rgb - share * key.rgb) / (1.0 - share), 0.0, 1.0);
  float rest = max(amountOf(clean), min(1.0, near * ${decimal(NEAR_GAIN)}) * tintOf(clean)) * shape.w;
  float alpha = seen.a * (1.0 - share);
  gl_FragColor = vec4(clamp(clean - rest * chroma, 0.0, 1.0) * alpha, alpha);
}`);

/** 能不能交給顯示卡；不能時畫布要放在處理器這邊，才讀得快。 */
export const canShade = () => filter.isUsable();

/** 去掉畫布上的布幕，回傳結果所在的畫布，內容到下次呼叫前有效。優先交給顯示卡，不能用時由處理器計算，直接改原本的畫布。 */
export function keyCanvas(context: OffscreenCanvasRenderingContext2D, settings: KeySettings): HTMLCanvasElement | OffscreenCanvas {
  const math = keyMath(settings);
  const { key, chroma, luma, scale, low, high, spill } = math;
  const { width, height } = context.canvas;
  const shaded = filter.run(context.canvas, { key: [...key, luma], chroma, shape: [scale, low, high, spill], pixel: [1 / width, 1 / height, 0] });
  if (shaded) return shaded;
  const picture = context.getImageData(0, 0, width, height);
  keyPixels(picture.data, width, math);
  context.putImageData(picture, 0, 0);
  return context.canvas;
}
