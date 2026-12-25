import { adjustCanvas, hasAdjustment, warmthGains, type ColorAdjustment } from './adjust-color';

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const VERTEX = `
attribute vec2 corner;
varying vec2 at;
void main() {
  at = corner;
  gl_Position = vec4(corner.x * 2.0 - 1.0, 1.0 - corner.y * 2.0, 0.0, 1.0);
}`;

/** 和 `adjustPixels` 的算法一樣。 */
const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D picture;
uniform vec3 settings;
uniform vec3 warmth;
varying vec2 at;
void main() {
  vec4 color = texture2D(picture, at);
  vec3 tone = clamp((pow(color.rgb, vec3(settings.x)) - 0.5) * settings.y + 0.5, 0.0, 1.0);
  float gray = dot(tone, vec3(0.2126, 0.7152, 0.0722));
  vec3 warm = clamp(clamp(mix(vec3(gray), tone, settings.z), 0.0, 1.0) * warmth, 0.0, 1.0);
  gl_FragColor = vec4(warm * color.a, color.a);
}`;

interface Shader {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  settings: WebGLUniformLocation | null;
  warmth: WebGLUniformLocation | null;
}

/** 沒有顯示卡時瀏覽器會用處理器模擬，比直接計算慢兩倍。 */
function isSoftware(gl: WebGLRenderingContext): boolean {
  const name = gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER;
  return /swiftshader|llvmpipe|software|basic render/i.test(String(gl.getParameter(name)));
}

function createShader(): Shader | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl', { antialias: false, depth: false, failIfMajorPerformanceCaveat: true });
  if (!gl || isSoftware(gl)) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, 'corner');
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [name, value] of [
    [gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
  ] as const) gl.texParameteri(gl.TEXTURE_2D, name, value);
  return { canvas, gl, settings: gl.getUniformLocation(program, 'settings'), warmth: gl.getUniformLocation(program, 'warmth') };
}

/** 整頁共用一個；瀏覽器能同時開的數量有限。null 是這個瀏覽器不能用。 */
let shared: Shader | null | undefined;

function shade(context: Context2D, value: ColorAdjustment): boolean {
  shared = shared === undefined ? createShader() : shared;
  if (!shared) return false;
  const { canvas, gl, settings, warmth } = shared;
  if (gl.isContextLost()) {
    // 例如電腦睡眠後醒來。下一格重新建立。
    shared = undefined;
    return false;
  }
  const { width, height } = context.canvas;
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
  gl.viewport(0, 0, width, height);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, context.canvas);
  gl.uniform3f(settings, 2 ** (-value.brightness / 100), 2 ** (value.contrast / 100), 1 + value.saturation / 100);
  gl.uniform3f(warmth, ...warmthGains(value.warmth));
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  if (gl.getError() !== gl.NO_ERROR) return false;
  context.save();
  context.resetTransform();
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'copy';
  context.drawImage(canvas, 0, 0);
  context.restore();
  return true;
}

/** 替畫布上的整個畫面調色。影片一秒有幾十格，優先交給顯示卡；不能用時改由處理器計算，結果一樣。 */
export function colorize(context: Context2D, value: ColorAdjustment): void {
  if (!hasAdjustment(value)) return;
  try {
    if (shade(context, value)) return;
  } catch {
    // 有些瀏覽器不能把畫布交給顯示卡，之後就不再試。
    shared = null;
  }
  adjustCanvas(context, value);
}
