import { adjustCanvas, hasAdjustment, warmthGains, type ColorAdjustment } from './adjust-color';
import { GlFilter } from './gl-filter';

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 和 `adjustPixels` 的算法一樣。 */
const filter = new GlFilter(`
uniform vec3 settings;
uniform vec3 warmth;
void main() {
  vec4 color = texture2D(picture, at);
  vec3 tone = clamp((pow(color.rgb, vec3(settings.x)) - 0.5) * settings.y + 0.5, 0.0, 1.0);
  float gray = dot(tone, vec3(0.2126, 0.7152, 0.0722));
  vec3 warm = clamp(clamp(mix(vec3(gray), tone, settings.z), 0.0, 1.0) * warmth, 0.0, 1.0);
  gl_FragColor = vec4(warm * color.a, color.a);
}`);

/** 替畫布上的整個畫面調色。影片一秒有幾十格，優先交給顯示卡；不能用時改由處理器計算，結果一樣。 */
export function colorize(context: Context2D, value: ColorAdjustment): void {
  if (!hasAdjustment(value)) return;
  const shaded = filter.run(context.canvas, {
    settings: [2 ** (-value.brightness / 100), 2 ** (value.contrast / 100), 1 + value.saturation / 100], warmth: warmthGains(value.warmth),
  });
  if (!shaded) return adjustCanvas(context, value);
  context.save();
  context.resetTransform();
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'copy';
  context.drawImage(shaded, 0, 0);
  context.restore();
}
