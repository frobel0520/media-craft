type Canvas = HTMLCanvasElement | OffscreenCanvas;

/** `at` 是畫面上的位置，左上角是 0。 */
const VERTEX = `
attribute vec2 corner;
varying vec2 at;
void main() {
  at = corner;
  gl_Position = vec4(corner.x * 2.0 - 1.0, 1.0 - corner.y * 2.0, 0.0, 1.0);
}`;

const HEADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D picture;
varying vec2 at;`;

/** 沒有顯示卡時瀏覽器會用處理器模擬，比直接計算慢兩倍。 */
function isSoftware(gl: WebGLRenderingContext): boolean {
  const name = gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER;
  return /swiftshader|llvmpipe|software|basic render/i.test(String(gl.getParameter(name)));
}

interface Program {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  program: WebGLProgram;
}

function createProgram(fragment: string): Program | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl', { antialias: false, depth: false, failIfMajorPerformanceCaveat: true });
  if (!gl || isSoftware(gl)) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, `${HEADER}\n${fragment}`]] as const) {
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
  return { canvas, gl, program };
}

/** 讓顯示卡替整個畫面算每個像素。每一種計算整頁共用一個；瀏覽器能同時開的數量有限。 */
export class GlFilter {
  /** null 是這個瀏覽器不能用。 */
  private ready: Program | null | undefined;

  /** `fragment` 用 `texture2D(picture, at)` 讀原本的顏色；輸出要先乘上透明度。 */
  constructor(private readonly fragment: string) {}

  /** 這個瀏覽器能不能用顯示卡計算。 */
  isUsable(): boolean {
    this.ready = this.ready === undefined ? createProgram(this.fragment) : this.ready;
    return this.ready !== null;
  }

  /** 回傳算好的畫布，內容到下次呼叫前有效；不能用時是 null，要自己計算。 */
  run(source: Canvas, values: Record<string, readonly number[]>): HTMLCanvasElement | null {
    try {
      return this.draw(source, values);
    } catch {
      // 有些瀏覽器不能把畫布交給顯示卡，之後就不再試。
      this.ready = null;
      return null;
    }
  }

  private draw(source: Canvas, values: Record<string, readonly number[]>): HTMLCanvasElement | null {
    if (!this.isUsable() || !this.ready) return null;
    const { canvas, gl, program } = this.ready;
    if (gl.isContextLost()) {
      // 例如電腦睡眠後醒來。下一格重新建立。
      this.ready = undefined;
      return null;
    }
    const { width, height } = source;
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    gl.viewport(0, 0, width, height);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    for (const [name, numbers] of Object.entries(values)) {
      const place = gl.getUniformLocation(program, name);
      if (numbers.length === 4) gl.uniform4fv(place, numbers as number[]);
      else gl.uniform3fv(place, numbers as number[]);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return gl.getError() === gl.NO_ERROR ? canvas : null;
  }
}
