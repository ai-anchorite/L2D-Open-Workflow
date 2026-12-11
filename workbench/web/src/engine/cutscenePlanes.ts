import type { Point } from "./cutsceneEngine";

/** Four projected corners define a homography. Homogeneous clip-space W makes the
 * interpolator sample the PNG in perspective across both triangles without a seam. */
export class CutscenePlanes {
  readonly gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private buffer: WebGLBuffer;
  private opacity: WebGLUniformLocation | null;
  private textures = new Set<WebGLTexture>();
  private sizes = new WeakMap<WebGLTexture, [number, number]>();
  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
    if (!gl) throw Error("过场舞台需要 WebGL2");
    this.gl = gl;
    this.program = gl.createProgram()!;
    const sources = [
      [gl.VERTEX_SHADER, `#version 300 es
layout(location=0) in vec3 clip; layout(location=1) in vec2 uv;
out vec2 tex; void main(){tex=uv;gl_Position=vec4(clip.xy*clip.z,0.,clip.z);}`],
      [gl.FRAGMENT_SHADER, `#version 300 es
precision mediump float; in vec2 tex; uniform sampler2D image; uniform float opacity;
out vec4 color; void main(){color=texture(image,tex)*opacity;}`],
    ] as const;
    for (const [type, src] of sources) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, src); gl.compileShader(shader); gl.attachShader(this.program, shader); gl.deleteShader(shader);
    }
    gl.linkProgram(this.program);
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(this.program) || "舞台着色器初始化失败");
    gl.useProgram(this.program);
    this.opacity = gl.getUniformLocation(this.program, "opacity");
    this.buffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, 80, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  }
  texture() {
    const gl = this.gl, tex = gl.createTexture()!;
    this.textures.add(tex); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
    return tex;
  }
  upload(tex: WebGLTexture, image: HTMLImageElement | HTMLCanvasElement) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const size = this.sizes.get(tex);
    if (size && size[0] === image.width && size[1] === image.height) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      this.sizes.set(tex, [image.width, image.height]);
    }
  }
  clear() {
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.gl.clearColor(.012, .019, .032, 1); this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }
  draw(tex: WebGLTexture, p: Point[], alpha = 1) {
    const [a, b, c, d] = p;
    // Intersection of the diagonals gives the four homogeneous weights.
    const ax = c[0] - a[0], ay = c[1] - a[1], bx = d[0] - b[0], by = d[1] - b[1];
    const det = ax * by - ay * bx;
    if (Math.abs(det) < 1e-6) return;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const s = (dx * by - dy * bx) / det, t = (dx * ay - dy * ax) / det;
    const weights = [1 - s, 1 - t, s, t];
    if (weights.some(v => v <= 0)) return;
    const data = new Float32Array(20);
    for (const [i, j] of [0, 1, 3, 2].entries()) {
      data.set([2 * p[j][0] / this.canvas.width - 1, 1 - 2 * p[j][1] / this.canvas.height, weights[j],
      j === 1 || j === 2 ? 1 : 0, j >= 2 ? 1 : 0], 5 * i);
    }
    const gl = this.gl; gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1f(this.opacity, alpha);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  dispose() {
    for (const tex of this.textures) this.gl.deleteTexture(tex);
    this.gl.deleteBuffer(this.buffer); this.gl.deleteProgram(this.program);
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
