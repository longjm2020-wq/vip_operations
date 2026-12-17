/**
 * 工作台内置底图（量子神经织网 / 事件视界）逐像素动态交互着色器与 2D 网格变形渲染器。
 * 1. 优先使用 WebGL 片元着色器按 `cover` + 居中坐标对原 JPG 底图进行实时流体波纹、旋涡旋转与次级引力透镜弯曲；
 * 2. 鼠标滑过、停留与点击脉冲波经过时，底图纹理自身同步产生局部波动扭曲与高光激亮；
 * 3. 在 WebGL 不可用时自动平滑回退为 Canvas 2D 分块网格扭曲渲染，保证全环境交互可用。
 */

export type BackdropWarpMode = "lattice" | "horizon" | "ripple";

export type WarpImpulseSample = {
  x: number;
  y: number;
  ageSec: number;
  strength: number;
};

export type WarpFrameInput = {
  width: number;
  height: number;
  timeSec: number;
  pointerX: number;
  pointerY: number;
  pointerActive: number;
  impulses: ReadonlyArray<WarpImpulseSample>;
  reducedMotion: boolean;
};

const MAX_SHADER_IMPULSES = 6;

const VERTEX_SHADER = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision mediump float;

varying vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_res;
uniform vec2 u_imgRes;
uniform float u_time;
uniform float u_mode;
uniform vec3 u_pointer;
uniform vec4 u_impulses[6];

// 计算与 CSS background-size: cover 居中对齐的纹理采样坐标
vec2 toCoverUv(vec2 px) {
  float viewAspect = u_res.x / max(u_res.y, 1.0);
  float imgAspect = u_imgRes.x / max(u_imgRes.y, 1.0);
  vec2 scale = vec2(1.0);
  if (viewAspect > imgAspect) {
    scale.y = imgAspect / viewAspect;
  } else {
    scale.x = viewAspect / imgAspect;
  }
  vec2 uv = px / max(u_res, vec2(1.0));
  return (uv - 0.5) * scale + 0.5;
}

void main() {
  vec2 px = v_uv * u_res;
  vec2 offset = vec2(0.0);
  float glow = 0.0;

  if (u_mode < 0.5) {
    // 「量子神经织网」：底层光丝呈舒缓正弦流体波纹，随时间缓慢呼吸流动
    float waveA = sin(px.x * 0.0065 - u_time * 0.55 + px.y * 0.0032);
    float waveB = cos(px.y * 0.0085 + u_time * 0.42 - px.x * 0.0025);
    offset += vec2(waveA * 4.5 + waveB * 2.2, waveB * 4.0 - waveA * 2.0);
  } else if (u_mode < 1.5) {
    // 「事件视界」：围绕视觉中心的柔和旋转与引力波呼吸脉动
    vec2 center = vec2(u_res.x * 0.44, u_res.y * 0.44);
    vec2 dc = px - center;
    float distC = length(dc);
    float ringBand = exp(-abs(distC - min(u_res.x, u_res.y) * 0.24) * 0.0055);
    float swirl = (sin(u_time * 0.48 - distC * 0.012) * 0.5 + 0.5) * 6.5 * ringBand;
    vec2 tangent = distC > 1.0 ? vec2(-dc.y, dc.x) / distC : vec2(0.0);
    offset += tangent * swirl + (dc / max(distC, 1.0)) * sin(u_time * 0.65 - distC * 0.016) * 2.6 * ringBand;
  } else {
    // 「深海波纹」：中国青绿水墨山水与江波倒影在微风洋流下的极缓水波光学折射
    float causticsX = sin(px.x * 0.0045 + u_time * 0.36 + px.y * 0.0028);
    float causticsY = cos(px.y * 0.0055 - u_time * 0.31 + px.x * 0.0022);
    offset += vec2(causticsX * 3.4, causticsY * 3.0);
  }

  // 鼠标连续动态场：局部流体弯曲 / 次级引力透镜偏折 / 水波光学折射 + 亮度激发
  if (u_pointer.z > 0.01) {
    vec2 dp = px - u_pointer.xy;
    float dist = length(dp);
    float reach = u_mode < 0.5 ? 270.0 : u_mode < 1.5 ? 255.0 : 275.0;
    if (dist < reach && dist > 0.5) {
      float t = 1.0 - dist / reach;
      float smoothF = t * t * (3.0 - 2.0 * t);
      vec2 dir = dp / dist;
      vec2 tang = vec2(-dir.y, dir.x);
      if (u_mode < 0.5) {
        // 神经织网在指针划过处产生电磁流体推波与微涡流
        float rippleMod = sin(dist * 0.045 - u_time * 3.8);
        offset -= dir * smoothF * 22.0 * u_pointer.z;
        offset += tang * smoothF * (8.5 * rippleMod) * u_pointer.z;
        glow += smoothF * 0.46 * u_pointer.z;
      } else if (u_mode < 1.5) {
        // 事件视界鼠标充当次级微引力透镜：弯曲光线并产生螺旋拖曳
        offset += (dir * (26.0 * smoothF) + tang * (16.0 * smoothF)) * u_pointer.z;
        glow += smoothF * 0.52 * u_pointer.z;
      } else {
        // 深海波纹水面折射：靠近指针产生水透镜起伏感与水下星光局部点亮
        float phaseWave = sin(dist * 0.055 - u_time * 4.2);
        offset += dir * smoothF * (13.0 * phaseWave) * u_pointer.z;
        glow += smoothF * 0.42 * u_pointer.z;
      }
    }
  }

  // 鼠标滑动 / 点击扩散脉冲环经过时引起纹理表面波前弯曲与高亮扫描
  for (int i = 0; i < 6; i++) {
    vec4 imp = u_impulses[i];
    if (imp.w > 0.001) {
      vec2 di = px - imp.xy;
      float d = length(di);
      float front = imp.z * (u_mode < 0.5 ? 240.0 : u_mode < 1.5 ? 220.0 : 175.0);
      float band = 72.0 + imp.z * 18.0;
      float delta = d - front;
      if (abs(delta) < band * 1.8) {
        float env = exp(-(delta * delta) / (2.0 * band * band * 0.36));
        float decay = exp(-1.05 * imp.z) * max(0.0, 1.0 - imp.z / 2.8);
        float energy = env * decay * imp.w;
        vec2 rDir = d > 1.0 ? di / d : vec2(0.0);
        offset += rDir * sin(delta * 0.09) * energy * 18.0;
        glow += energy * 0.55;
      }
    }
  }

  vec2 texUv = toCoverUv(px + offset);
  // 边缘温和镜像/夹紧防出界伪影
  vec2 clampedUv = clamp(texUv, vec2(0.002), vec2(0.998));
  vec4 baseColor = texture2D(u_tex, clampedUv);

  // 严格按 premultipliedAlpha: true 输出预乘色，确保 WebGL（桌面端）与 Canvas 2D 回退（无 GPU 网页端）亮度完全一致
  float baseAlpha = u_mode < 0.5 ? 0.46 : u_mode < 1.5 ? 0.44 : 0.74;
  float boostAlpha = clamp(glow, 0.0, 0.65);
  float outAlpha = clamp(baseAlpha + boostAlpha * 0.32, 0.40, 0.96);
  vec3 tint = u_mode < 0.5 ? vec3(0.28, 0.88, 0.94) : u_mode < 1.5 ? vec3(0.58, 0.78, 1.0) : vec3(0.76, 0.92, 1.0);
  vec3 lit = min(baseColor.rgb * outAlpha + baseColor.rgb * tint * (boostAlpha * 0.36 * outAlpha), vec3(outAlpha));

  gl_FragColor = vec4(lit, outAlpha);
}
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/**
 * 计算离散网格节点在当前鼠标及脉动场下的 2D 回退位移（与着色器物理模型同源）。
 */
export function computeFallbackWarpDisplacement(
  px: number,
  py: number,
  mode: BackdropWarpMode,
  input: WarpFrameInput,
): { dx: number; dy: number } {
  const t = input.reducedMotion ? 0 : input.timeSec;
  let dx = 0;
  let dy = 0;

  if (mode === "lattice") {
    dx += Math.sin(px * 0.0065 - t * 0.55 + py * 0.0032) * 4.5;
    dy += Math.cos(py * 0.0085 + t * 0.42 - px * 0.0025) * 4.0;
  } else if (mode === "horizon") {
    const cx = input.width * 0.44;
    const cy = input.height * 0.44;
    const dcx = px - cx;
    const dcy = py - cy;
    const distC = Math.hypot(dcx, dcy);
    if (distC > 1) {
      const band = Math.exp(-Math.abs(distC - Math.min(input.width, input.height) * 0.24) * 0.0055);
      const swirl = (Math.sin(t * 0.48 - distC * 0.012) * 0.5 + 0.5) * 6.5 * band;
      dx += (-dcy / distC) * swirl;
      dy += (dcx / distC) * swirl;
    }
  } else {
    dx += Math.sin(px * 0.0045 + t * 0.36 + py * 0.0028) * 3.4;
    dy += Math.cos(py * 0.0055 - t * 0.31 + px * 0.0022) * 3.0;
  }

  if (input.pointerActive > 0.01) {
    const dpx = px - input.pointerX;
    const dpy = py - input.pointerY;
    const dist = Math.hypot(dpx, dpy);
    const reach = mode === "lattice" ? 270 : mode === "horizon" ? 255 : 275;
    if (dist < reach && dist > 0.5) {
      const f = 1 - dist / reach;
      const smooth = f * f * (3 - 2 * f);
      const nx = dpx / dist;
      const ny = dpy / dist;
      if (mode === "lattice") {
        dx -= nx * smooth * 22 * input.pointerActive;
        dy -= ny * smooth * 22 * input.pointerActive;
      } else if (mode === "horizon") {
        dx += (nx * 26 - ny * 16) * smooth * input.pointerActive;
        dy += (ny * 26 + nx * 16) * smooth * input.pointerActive;
      } else {
        const wave = Math.sin(dist * 0.055 - t * 4.2);
        dx += nx * smooth * 13 * wave * input.pointerActive;
        dy += ny * smooth * 13 * wave * input.pointerActive;
      }
    }
  }

  return { dx, dy };
}

export class WorkspaceImageWarpRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly mode: BackdropWarpMode;
  private readonly onReadyChange: (ready: boolean) => void;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private tex: WebGLTexture | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private img: HTMLImageElement | null = null;
  private imgLoaded = false;
  private disposed = false;

  // WebGL uniform locations
  private uRes: WebGLUniformLocation | null = null;
  private uImgRes: WebGLUniformLocation | null = null;
  private uTime: WebGLUniformLocation | null = null;
  private uMode: WebGLUniformLocation | null = null;
  private uPointer: WebGLUniformLocation | null = null;
  private uImpulses: WebGLUniformLocation | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    src: string,
    mode: BackdropWarpMode,
    onReadyChange: (ready: boolean) => void,
  ) {
    this.canvas = canvas;
    this.mode = mode;
    this.onReadyChange = onReadyChange;

    this.initContext();
    this.loadTextureImage(src);
  }

  private initContext(): void {
    const gl =
      this.canvas.getContext("webgl", {
        alpha: true,
        antialias: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: true,
      }) ||
      (this.canvas.getContext("experimental-webgl", {
        alpha: true,
        antialias: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: true,
      }) as WebGLRenderingContext | null);

    if (gl) {
      const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
      if (vs && fs) {
        const prog = gl.createProgram();
        if (prog) {
          gl.attachShader(prog, vs);
          gl.attachShader(prog, fs);
          gl.linkProgram(prog);
          if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
            const buf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            gl.bufferData(
              gl.ARRAY_BUFFER,
              new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
              gl.STATIC_DRAW,
            );
            const loc = gl.getAttribLocation(prog, "a_pos");
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

            this.gl = gl;
            this.program = prog;
            this.uRes = gl.getUniformLocation(prog, "u_res");
            this.uImgRes = gl.getUniformLocation(prog, "u_imgRes");
            this.uTime = gl.getUniformLocation(prog, "u_time");
            this.uMode = gl.getUniformLocation(prog, "u_mode");
            this.uPointer = gl.getUniformLocation(prog, "u_pointer");
            this.uImpulses = gl.getUniformLocation(prog, "u_impulses");
            return;
          }
          gl.deleteProgram(prog);
        }
      }
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
    }

    // 回退 Canvas 2D 分块变形上下文
    this.ctx2d = this.canvas.getContext("2d");
  }

  private loadTextureImage(src: string): void {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (this.disposed) return;
      this.img = img;
      if (this.gl && this.program) {
        const gl = this.gl;
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        this.tex = tex;
      }
      this.imgLoaded = true;
      this.onReadyChange(true);
    };
    img.onerror = () => {
      if (!this.disposed) {
        this.imgLoaded = false;
        this.onReadyChange(false);
      }
    };
    img.src = src;
  }

  public isReady(): boolean {
    return this.imgLoaded;
  }

  public render(input: WarpFrameInput): void {
    if (this.disposed || !this.imgLoaded || !this.img) return;
    const { width, height } = input;
    if (width <= 0 || height <= 0) return;

    if (this.gl && this.program && this.tex) {
      const gl = this.gl;
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(this.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.tex);

      gl.uniform2f(this.uRes, width, height);
      gl.uniform2f(
        this.uImgRes,
        this.img.naturalWidth || width,
        this.img.naturalHeight || height,
      );
      gl.uniform1f(this.uTime, input.reducedMotion ? 0 : input.timeSec);
      gl.uniform1f(
        this.uMode,
        this.mode === "lattice" ? 0 : this.mode === "horizon" ? 1 : 2,
      );
      gl.uniform3f(
        this.uPointer,
        input.pointerX,
        input.pointerY,
        input.reducedMotion ? 0 : input.pointerActive,
      );

      const packed = new Float32Array(MAX_SHADER_IMPULSES * 4);
      const count = Math.min(MAX_SHADER_IMPULSES, input.impulses.length);
      for (let i = 0; i < count; i++) {
        const imp = input.impulses[i];
        packed[i * 4] = imp.x;
        packed[i * 4 + 1] = imp.y;
        packed[i * 4 + 2] = imp.ageSec;
        packed[i * 4 + 3] = imp.strength;
      }
      gl.uniform4fv(this.uImpulses, packed);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return;
    }

    // 2D 分块实时扭曲回退（无 WebGL 环境）
    const ctx = this.ctx2d;
    if (!ctx) return;
    const dpr = this.canvas.width / Math.max(1, width);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const iw = this.img.naturalWidth || width;
    const ih = this.img.naturalHeight || height;
    const scale = Math.max(width / iw, height / ih);
    const drawW = iw * scale;
    const drawH = ih * scale;
    const offX = (width - drawW) * 0.5;
    const offY = (height - drawH) * 0.5;

    const cols = 16;
    const rows = 10;
    const cellW = width / cols;
    const cellH = height / rows;

    ctx.globalAlpha =
      this.mode === "lattice" ? 0.46 : this.mode === "horizon" ? 0.44 : 0.74;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const destX = c * cellW;
        const destY = r * cellH;
        const { dx, dy } = computeFallbackWarpDisplacement(
          destX + cellW * 0.5,
          destY + cellH * 0.5,
          this.mode,
          input,
        );
        const sx = Math.max(0, (destX - offX) / scale);
        const sy = Math.max(0, (destY - offY) / scale);
        const sw = Math.min(iw - sx, cellW / scale);
        const sh = Math.min(ih - sy, cellH / scale);
        if (sw <= 1 || sh <= 1) continue;
        ctx.drawImage(
          this.img,
          sx,
          sy,
          sw,
          sh,
          destX + dx - 1,
          destY + dy - 1,
          cellW + 2,
          cellH + 2,
        );
      }
    }
    ctx.globalAlpha = 1;
  }

  public dispose(): void {
    this.disposed = true;
    if (this.gl) {
      if (this.tex) this.gl.deleteTexture(this.tex);
      if (this.program) this.gl.deleteProgram(this.program);
    }
    this.img = null;
  }
}
