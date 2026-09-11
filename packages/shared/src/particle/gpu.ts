/**
 * 粒子图片形变引擎（WebGL2 点精灵版，零依赖）
 *
 * 为什么 Canvas 2D 之外还要一个 GPU 引擎：人像这类线稿形态的清晰度直接取决于
 * 「粒子数 ≥ 边缘像素数」。Canvas 2D 每帧 fill 的成本把粒子预算锁死在几千，
 * 采样画布只能按预算反推缩小，细节天花板就被焊死了；GPU 点精灵一次 drawArrays
 * 画 4 万个点和画 4 千个成本几乎一样，采样可以贴着素材原分辨率跑全量像素 ——
 * 线条不再需要抽样，这是从根上解决「人物糊」的路径，也是业界图片粒子案例
 * （ykob/sketch-threejs 的 imgParticle、Codrops「Interactive Particles with
 * Three.js」、Three.js Journey 的 Particles Morphing Shader 一课）的共同做法：
 *
 *   1. 全量像素采样，逐粒子携带素材明度（shade），颜色按明度映射而不是随机色带；
 *   2. 形变在顶点着色器里做：aFrom/aTo 两套坐标 + 逐粒子延迟与 sin 包络，
 *      CPU 在每次形变开始时上传一次缓冲，帧循环期间零 JavaScript 参与；
 *   3. 点精灵片元做软圆盘，两层绘制（细亮核心 + 大而淡的光晕）加加色混合，
 *      得到「清晰线条 + 泛光」的观感，不需要泛光后处理。
 *
 * 与 Canvas 2D 引擎（canvas.ts）的关系：同一套采样管线（renderSource /
 * buildMask / Morton 序 + 抖动）、同一套形变数学（错峰弧线 + 径向爆发 + 切向扭转）、
 * 同一套组件接口（setShapes / goTo / start / shapesList），本文件只替换「绘制层」。
 * Canvas 2D 引擎继续保留，作为无 WebGL2 环境（旧 Safari / 老 Android WebView）
 * 的兜底，由组件负责选择与降级。
 */

import { buildPointCloud, isMobileLayout, type MorphShape, type RGB } from './canvas';

export interface ParticleMorphGpuOptions {
  /** 粒子数，默认按设备取 16000（移动）/ 42000（桌面） */
  count?: number;
  /** 单次形变时长（毫秒），默认 1500 */
  transitionMs?: number;
  /** 形变完成后的停留时长（毫秒），默认 2600 */
  holdMs?: number;
  /** 是否自动轮播，默认 true */
  autoRotate?: boolean;
  /** 双色映射：明度低 → 第一色，明度高 → 第二色，默认品牌亮青 */
  palette?: [RGB, RGB];
  /** 核心点径（CSS 像素），默认 1.1 */
  dotRadius?: number;
  /** 光晕层透明度，默认 0.06 */
  glowAlpha?: number;
  /** 光晕层强度倍数，默认 1 */
  glowStrength?: number;
  /** 核心层透明度，默认 0.9 */
  coreAlpha?: number;
  /** 全局怠速漂移倍率，默认 1；线稿形态还会乘 shape.sample.driftScale */
  drift?: number;
  /**
   * 形态在舞台上的填充系数：形态外接圆直径 = min(画布宽高) × 2 × 该值，默认 0.42。
   *
   * 与 Canvas 引擎的 draw() 里同一系数同源（landing 三端形态的取景框）。
   * 照片等需要铺满舞台的验证页可调大到 0.5。
   */
  scaleFill?: number;
  /** 设备像素比上限，默认 2 */
  maxPixelRatio?: number;
  /**
   * WebGL 上下文电源偏好，默认 'high-performance'。
   * 短命画布（如启动画面，存活一两秒）应传 'default'：双显卡笔记本上
   * high-performance 会为一次几秒的动画唤醒独显，功耗与唤醒延迟都不划算；
   * 长驻的落地页轮播才值得留在高性能 GPU 上。
   */
  powerPreference?: WebGLPowerPreference;
  /** 指针排斥强度（CSS 像素），默认 64 */
  pointerPush?: number;
  /**
   * 首次形变的起点改成「散落」而不是「目标位」，默认 false。
   *
   * 默认行为下首次 goTo 的 from 直接复制 to（起点即终点），粒子只会被
   * 爆发包络推开再回位 —— 观感是「原地炸开再收」，适合落地页轮播的第一帧
   * （第一眼就该是完整图形，不该等它从别处飞过来）。
   *
   * 置 true 时 from 会被填成围绕中心的随机散布（半径约 1.1~1.9 归一化单位，
   * 多数落在画面外），于是粒子从四周飞入聚成图形 —— 这是**启动画面**要的观感：
   * 「正在把界面拼出来」。配合 aData 里的弧线与爆发幅，飞行路径自带弧度与错峰。
   */
  introScatter?: boolean;
  onShapeChange?: (shape: MorphShape, index: number) => void;
  /** 运行中 WebGL 上下文丢失时回调；组件借此把区块降级到 Canvas 2D 引擎 */
  onContextLost?: () => void;
}

export interface MorphEngine {
  readonly shapesList: readonly MorphShape[];
  goTo(index: number, manual?: boolean): void;
  setShapes(shapes: MorphShape[], options?: { keepActive?: boolean }): void;
  start(): void;
  destroy(): void;
}

const TAU = Math.PI * 2;

/**
 * 确定性伪随机（0..1）。与着色器里 fract(sin(x) * 43758.5453) 同一套风格，
 * 便于「CPU 生成的散布」和「GPU 里派生的漂移/色调」互相对账。
 * 用确定性哈希而不是 Math.random：同一份素材每次构造得到同一张散布图，
 * 出问题时截两次图就能对比，随机源会让视觉回归无法复现。
 */
function hash01(seed: number): number {
  const value = Math.sin(seed * 12.9898) * 43758.5453;
  return value - Math.floor(value);
}

const VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aFrom;
layout(location = 1) in vec2 aTo;
/* 形变常量：(错峰延迟, 带方向的弧线幅, 径向爆发幅, 弧线方向 ±1) */
layout(location = 2) in vec4 aData;
/* 观感常量：(怠速漂移幅 px, 尺寸档倍率, 素材明度 shade, 漂移相位) */
layout(location = 3) in vec4 aLook;
/* 素材本色（0..1 RGB），colorMode='vertex' 的形态消费，palette 形态忽略 */
layout(location = 4) in vec3 aColor;

uniform float uProgress;
uniform float uTime;
/* 归一化坐标 → CSS 像素的缩放与画布尺寸 */
uniform float uScale;
uniform vec2 uResolution;
/* 怠速漂移倍率（全局 × 形态 driftScale），静态帧置 0 */
uniform float uDrift;
uniform float uSizePx;
uniform float uPixelRatio;
uniform vec2 uPointer;
uniform float uPointerRadius;
uniform float uPointerPush;
uniform float uBreath;
/* 1 = 粒子用 aColor 本色，0 = 按明度在 uColorA/uColorB 间映射 */
uniform float uVertexColor;
/* 1 = 明度反转（duotone 版画效果，高调素材防过曝） */
uniform float uShadeFlip;

out float vShade;
out vec3 vRGB;
out float vTint;

void main() {
  float delay = aData.x;
  float local = clamp((uProgress - delay) / max(1.0 - delay, 0.0001), 0.0, 1.0);
  float t = local < 0.5
    ? 4.0 * local * local * local
    : 1.0 - pow(-2.0 * local + 2.0, 3.0) * 0.5;
  float envelope = sin(3.141592653589793 * t);

  /* 与 Canvas 2D 引擎 updateDisplayed 同一套数学：弧线 + 爆发 + 扭转 */
  vec2 delta = aTo - aFrom;
  float dist = max(length(delta), 0.0001);
  vec2 mid = aFrom + delta * t;
  float radial = max(length(mid), 0.0001);
  float arc = envelope * aData.y;
  float blast = envelope * aData.z;
  float twist = aData.w * blast * 0.38;

  float x = mid.x - (delta.y / dist) * arc + (mid.x / radial) * blast - (mid.y / radial) * twist;
  float y = mid.y + (delta.x / dist) * arc + (mid.y / radial) * blast + (mid.x / radial) * twist;

  /* 怠速漂移：aLook.x 以 CSS 像素计幅值（与 Canvas 引擎 driftAmp 同分布），
   * 但这里坐标还是归一化空间，必须先除以 uScale 换算，否则幅值会被
   * 乘进 uScale（×232）放大成满屏乱飞 —— 首版就是栽在这一步。 */
  float speed = 0.00018 + fract(sin(aLook.w * 41.0 + 9.0) * 43758.5453) * 0.00018;
  float drift = aLook.x * uDrift / max(uScale, 0.0001);
  x += cos(uTime * speed + aLook.w) * drift;
  y += sin(uTime * speed * 0.83 + aLook.w) * drift;

  vec2 screen = vec2(uResolution.x * 0.5, uResolution.y * 0.5) + vec2(x, y) * uScale * uBreath;

  if (uPointerRadius > 0.0) {
    vec2 d = screen - uPointer;
    float dd = length(d);
    if (dd > 0.0 && dd < uPointerRadius) {
      float strength = pow(1.0 - dd / uPointerRadius, 2.0) * uPointerPush;
      vec2 n = d / dd;
      screen += vec2(n.x * strength - n.y * strength * 0.4, n.y * strength + n.x * strength * 0.4);
    }
  }

  vec2 clip = screen / uResolution * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  gl_PointSize = max(1.0, uSizePx * aLook.y * uPixelRatio);

  vShade = mix(aLook.z, 1.0 - aLook.z, uShadeFlip);
  vRGB = aColor;
  vTint = 0.86 + fract(sin(aData.w * 67.0 + 23.0) * 43758.5453) * 0.28;
}
`;

const FRAG_SRC = `#version 300 es
precision mediump float;

in float vShade;
in vec3 vRGB;
in float vTint;

uniform vec3 uColorA;
uniform vec3 uColorB;
uniform float uAlpha;
uniform float uVertexColor;

out vec4 outColor;

void main() {
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  float d = dot(uv, uv);
  /* 衰减曲线偏硬：d=0.32 就到全亮、0.85 处才熄掉，有效点径 ≈ 几何直径的 92%。
   * 软曲线（0.5→1.0）会把有效点径缩到 70%，点阵覆盖率上不去，
   * 照片模式的亮度会被深底从缝隙里吃掉一截。 */
  float a = (1.0 - smoothstep(0.32, 0.85, d)) * uAlpha * vTint;
  if (a < 0.004) discard;
  vec3 base = mix(mix(uColorA, uColorB, vShade), vRGB, uVertexColor);
  vec3 color = base * a; /* 预乘 alpha */
  outColor = vec4(color, a);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('createShader failed');
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`shader compile failed: ${log ?? 'unknown'}`);
  }
  return shader;
}

/** 确定性伪随机，与 Canvas 2D 引擎的 hash 同式，保证两端粒子参数观感一致 */
function hash(seed: number): number {
  const value = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return value - Math.floor(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export class ParticleMorphGpu implements MorphEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buffers: Record<'from' | 'to' | 'data' | 'look' | 'color', WebGLBuffer>;
  private readonly uniforms: Record<string, WebGLUniformLocation | null> = {};

  private readonly options: Required<
    Pick<
      ParticleMorphGpuOptions,
      | 'transitionMs'
      | 'holdMs'
      | 'autoRotate'
      | 'palette'
      | 'dotRadius'
      | 'glowAlpha'
      | 'glowStrength'
      | 'coreAlpha'
      | 'drift'
      | 'scaleFill'
      | 'maxPixelRatio'
      | 'powerPreference'
      | 'pointerPush'
      | 'introScatter'
    >
  >;
  private readonly callbacks: Pick<ParticleMorphGpuOptions, 'onShapeChange' | 'onContextLost'>;

  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly finePointer = window.matchMedia('(pointer: fine)');
  private readonly mobile: boolean;

  private shapes: MorphShape[] = [];
  private cache = new Map<string, { positions: Float32Array; shade: Float32Array; colors: Float32Array }>();
  /** 缓存命中判定要连素材一起比：同 key 换素材（矢量→真实感渲染图）必须重采样 */
  private cacheShapes = new Map<string, MorphShape>();
  private readonly count: number;

  private from: Float32Array;
  private to: Float32Array;
  private look = new Float32Array(0);
  private started = false;
  /** 当前形态是否使用素材本色（colorMode='vertex'） */
  private vertexColor = false;
  /** 当前形态是否反转明度映射（lumaInvert） */
  private shadeFlip = false;
  /** 当前形态是否满覆盖采样（fullFrame），决定混合模式 */
  private fullFrameShape = false;
  /** 当前形态的点径缩放（shape.sample.dotScale） */
  private dotScale = 1;
  /** 滚动驱动模式：uProgress 由 scrub() 给出，autoRotate 失效 */
  private scrubActive = false;
  private scrubProgress = 0;
  /** 当前已上传的 from/to 形态对（下标），变化时才重传缓冲 */
  private scrubPair = -1;

  private active = -1;
  private currentDrift = 1;
  private transitionStart = 0;
  private transitionDuration = 0;
  private nextSwitchAt = 0;
  private manualUntil = 0;
  private paused = false;
  private visible = true;
  private running = false;
  private frameHandle = 0;

  private width = 0;
  private height = 0;
  private pixelRatio = 1;

  private pointerX = -1e5;
  private pointerY = -1e5;
  private pointerActive = false;

  private intersectionObserver: IntersectionObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private readonly handleElementResize = (entries: ResizeObserverEntry[]): void => {
    const box = entries[0]?.contentRect;
    if (!box || box.width < 1 || box.height < 1) return;
    this.applySize(box.width, box.height);
  };

  private readonly handleVisibility = (): void => {
    if (document.hidden) {
      this.cancelFrame();
    } else {
      this.requestFrame();
    }
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    const rect = this.canvas.getBoundingClientRect();
    this.pointerX = event.clientX - rect.left;
    this.pointerY = event.clientY - rect.top;
    this.pointerActive = true;
  };

  private readonly handlePointerLeave = (): void => {
    this.pointerActive = false;
  };

  private readonly handleMotionChange = (): void => {
    this.nextSwitchAt = performance.now() + this.options.transitionMs + this.options.holdMs;
    this.requestFrame();
  };

  private readonly handleContextLost = (event: Event): void => {
    /*
     * 上下文一旦丢失，这张画布的上下文类型就定格了，无法再退回 getContext('2d')。
     * preventDefault 阻止浏览器弹「上下文丢失」后，由组件换新画布节点重建 Canvas 2D 引擎。
     */
    event.preventDefault();
    this.destroy();
    this.callbacks.onContextLost?.();
  };

  constructor(canvas: HTMLCanvasElement, options: ParticleMorphGpuOptions = {}) {
    // getContext 必须在 this.options 组装前发生，电源偏好从原始 options 单独取
    const powerPreference = options.powerPreference ?? 'high-performance';
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      powerPreference,
    });
    if (!gl) throw new Error('webgl2 unavailable');
    this.canvas = canvas;
    this.gl = gl;
    this.mobile = isMobileLayout();
    this.count = Math.max(200, Math.round(options.count ?? (this.mobile ? 16000 : 42000)));
    this.options = {
      transitionMs: options.transitionMs ?? 1500,
      holdMs: options.holdMs ?? 2600,
      autoRotate: options.autoRotate ?? true,
      palette: options.palette ?? [
        [45, 212, 191],
        [153, 246, 228],
      ],
      dotRadius: options.dotRadius ?? 1.1,
      glowAlpha: options.glowAlpha ?? 0.06,
      glowStrength: options.glowStrength ?? 1,
      coreAlpha: options.coreAlpha ?? 0.9,
      drift: options.drift ?? 1,
      scaleFill: options.scaleFill ?? (this.mobile ? 0.4 : 0.42),
      maxPixelRatio: options.maxPixelRatio ?? 2,
      powerPreference,
      pointerPush: options.pointerPush ?? 64,
      introScatter: options.introScatter ?? false,
    };
    this.callbacks = {
      onShapeChange: options.onShapeChange,
      onContextLost: options.onContextLost,
    };

    const program = gl.createProgram();
    if (!program) throw new Error('createProgram failed');
    const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(`program link failed: ${log ?? 'unknown'}`);
    }
    this.program = program;
    gl.useProgram(program);
    for (const name of [
      'uProgress',
      'uTime',
      'uScale',
      'uResolution',
      'uDrift',
      'uSizePx',
      'uPixelRatio',
      'uPointer',
      'uPointerRadius',
      'uPointerPush',
      'uBreath',
      'uVertexColor',
      'uShadeFlip',
      'uColorA',
      'uColorB',
      'uAlpha',
    ]) {
      this.uniforms[name] = gl.getUniformLocation(program, name);
    }

    this.buffers = {
      from: this.makeBuffer(),
      to: this.makeBuffer(),
      data: this.makeBuffer(),
      look: this.makeBuffer(),
      color: this.makeBuffer(),
    };
    this.from = new Float32Array(this.count * 2);
    this.to = new Float32Array(this.count * 2);

    const vao = gl.createVertexArray();
    if (!vao) throw new Error('createVertexArray failed');
    this.vao = vao;
    gl.bindVertexArray(vao);
    this.bindAttribute(this.buffers.from, 0, 2);
    this.bindAttribute(this.buffers.to, 1, 2);
    this.bindAttribute(this.buffers.data, 2, 4);
    this.bindAttribute(this.buffers.look, 3, 4);
    this.bindAttribute(this.buffers.color, 4, 3);
    gl.bindVertexArray(null);

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE); /* 加色混合：核心层叠出光核，光晕层叠出柔光 */
    gl.clearColor(0, 0, 0, 0);

    this.buildParticleConstants();
    canvas.addEventListener('webglcontextlost', this.handleContextLost);
  }

  get shapesList(): readonly MorphShape[] {
    return this.shapes;
  }

  get activeIndex(): number {
    return this.active;
  }

  get particleCount(): number {
    return this.count;
  }

  private makeBuffer(): WebGLBuffer {
    const buffer = this.gl.createBuffer();
    if (!buffer) throw new Error('createBuffer failed');
    return buffer;
  }

  private bindAttribute(buffer: WebGLBuffer, location: number, size: number): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, size * 4 * this.count, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
  }

  /** 逐粒子的形变与观感常量：与 Canvas 2D 引擎 rebuildParticleConstants 同参数 */
  private buildParticleConstants(): void {
    const gl = this.gl;
    const data = new Float32Array(this.count * 4);
    const look = new Float32Array(this.count * 4);
    for (let i = 0; i < this.count; i += 1) {
      const dir = hash(i * 7 + 19) > 0.5 ? 1 : -1;
      data[i * 4 + 0] = hash(i * 23 + 31) * 0.38; /* 错峰延迟窗口与 Canvas 引擎一致 */
      data[i * 4 + 1] = (0.03 + hash(i * 11 + 3) * 0.065) * dir;
      data[i * 4 + 2] = 0.075 + hash(i * 29 + 17) * 0.25;
      data[i * 4 + 3] = dir;

      look[i * 4 + 0] = 0.55 + hash(i * 37 + 5) * (this.mobile ? 0.7 : 1.55);
      /* 尺寸四档：偏小档多一些，少数粒子明显偏大 —— 与 Canvas 引擎 sizeSpread 同分布 */
      const sizeRoll = hash(i * 67 + 23);
      const level = sizeRoll < 0.42 ? 0 : sizeRoll < 0.82 ? 1 : sizeRoll < 0.96 ? 2 : 3;
      look[i * 4 + 1] = [0.62, 0.95, 1.35, 1.95][level];
      look[i * 4 + 2] = 1;
      look[i * 4 + 3] = hash(i * 43 + 13) * TAU;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.data);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.look);
    gl.bufferData(gl.ARRAY_BUFFER, look, gl.STATIC_DRAW);
    this.look = look;
  }

  setShapes(shapes: MorphShape[], { keepActive = false }: { keepActive?: boolean } = {}): void {
    const currentKey = this.shapes[this.active]?.key;

    this.shapes = shapes;
    for (const key of Array.from(this.cache.keys())) {
      if (!shapes.some((shape) => shape.key === key)) {
        this.cache.delete(key);
        this.cacheShapes.delete(key);
      }
    }
    /*
     * 同 key 但换成了新素材对象（如矢量形态异步替换为真实感渲染图）：
     * 旧点云必须作废重采，否则替换不生效、画面停在旧素材上。
     */
    for (const [key, cachedShape] of Array.from(this.cacheShapes)) {
      const incoming = shapes.find((shape) => shape.key === key);
      if (incoming && incoming !== cachedShape) {
        this.cache.delete(key);
        this.cacheShapes.delete(key);
      }
    }
    if (!shapes.length) return;

    if (keepActive && currentKey) {
      const index = shapes.findIndex((shape) => shape.key === currentKey);
      if (index >= 0) {
        if (index !== this.active) this.goTo(index);
        return;
      }
    }
    this.goTo(0);
  }

  next(): void {
    if (!this.shapes.length) return;
    this.goTo((this.active + 1) % this.shapes.length);
  }

  /** 切换形态；manual 为 true 时延长停留，避免自动轮播立刻打断用户操作 */
  goTo(index: number, manual = false): void {
    const shape = this.shapes[index];
    if (!shape) return;

    const cloud = this.cloudOf(shape);
    if (!cloud) return;

    if (!this.started) {
      /* 启动画面要的是「从四周飞入聚成图形」，落地页第一帧要的是「直接就是图形」 */
      if (this.options.introScatter) this.fillScatter(this.from);
      else this.from.set(cloud.positions);
      this.started = true;
    } else {
      /* 上一形态的目标位直接成为本次起点：形变中段切换会跳过剩余飞行路径，
       * 但中段粒子本就被爆发包络炸散，视觉上是连续的 */
      this.from.set(this.to);
    }
    this.to.set(cloud.positions);
    for (let i = 0; i < this.count; i += 1) {
      this.look[i * 4 + 2] = cloud.shade[i];
    }
    this.vertexColor = shape.sample?.colorMode === 'vertex';
    this.shadeFlip = shape.sample?.lumaInvert === true;
    this.fullFrameShape = shape.sample?.fullFrame === true;
    this.dotScale = shape.sample?.dotScale ?? 1;
    /* 手动切换后作废滚动配对：scrub 恢复时按新位置重传缓冲 */
    this.scrubPair = -1;

    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.from);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.from);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.to);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.to);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.look);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.look);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.color);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, cloud.colors);

    this.currentDrift = this.options.drift * (shape.sample?.driftScale ?? 1);

    const now = performance.now();
    this.transitionStart = now;
    this.transitionDuration = this.options.transitionMs;
    this.nextSwitchAt = now + this.options.transitionMs + this.options.holdMs;
    if (manual) this.manualUntil = now + 7000;

    this.active = index;
    this.callbacks.onShapeChange?.(shape, index);
    this.requestFrame();
  }

  /**
   * 把起始缓冲填成围绕中心的随机散布（归一化坐标，图形本体大致在 ±1 内）。
   *
   * 半径取 1.15~1.9：下界保证粒子一开始在图形之外（否则收敛幅度太小看不出来），
   * 上界配合 uScale 大致落在画面边缘附近 —— 再远就只是「一堆点从很远处赶来」，
   * 飞行时间被吃在画外，反而看不出汇聚。
   */
  private fillScatter(target: Float32Array): void {
    for (let i = 0; i < this.count; i += 1) {
      const angle = hash01(i * 131 + 17) * TAU;
      const radius = 1.15 + hash01(i * 197 + 29) * 0.75;
      target[i * 2] = Math.cos(angle) * radius;
      target[i * 2 + 1] = Math.sin(angle) * radius;
    }
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.requestFrame();
  }  /** 运行时调整核心点径（游乐页滑杆用），下一帧即生效 */
  setDotRadius(value: number): void {
    this.options.dotRadius = clamp(value, 0.5, 6);
    this.requestFrame();
  }

  /**
   * 滚动驱动模式开关：开启后 autoRotate 失效，形变进度完全由 scrub(t) 给出。
   * 由组件在「桌面精确指针 + 非 reduced-motion」时启用。
   */
  setScrubEnabled(on: boolean): void {
    if (this.scrubActive === on) return;
    this.scrubActive = on;
    this.scrubPair = -1;
    this.scrubProgress = on ? 0 : 1;
    this.requestFrame();
  }

  /**
   * 滚动驱动核心：t ∈ [0, shapes.length-1]，整数是形态序号、小数是过渡进度。
   * 跨越形态边界时才重传 from/to 缓冲（滚动是连续的，重传频率很低）；
   * uProgress 直接取小数部分——滚动倒回去，粒子就按原路径倒着飞。
   * 活跃形态随 round(t) 变化并回调 onShapeChange，chips 高亮与滚动同步。
   */
  scrub(t: number): void {
    const max = this.shapes.length - 1;
    if (max < 1) return;
    const v = clamp(t, 0, max);
    const i = Math.min(Math.floor(v), max - 1);
    const toShape = this.shapes[i + 1];
    const fromShape = this.shapes[i];
    const pair = i * 1000 + (i + 1);
    if (pair !== this.scrubPair) {
      const from = this.cloudOf(fromShape);
      const to = this.cloudOf(toShape);
      if (!from || !to) return;
      this.from.set(from.positions);
      this.to.set(to.positions);
      for (let k = 0; k < this.count; k += 1) this.look[k * 4 + 2] = to.shade[k];
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.from);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.from);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.to);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.to);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.look);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.look);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.color);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, to.colors);
      this.scrubPair = pair;
      this.currentDrift = this.options.drift * (toShape.sample?.driftScale ?? 1);
      this.vertexColor = toShape.sample?.colorMode === 'vertex';
      this.fullFrameShape = toShape.sample?.fullFrame === true;
      this.shadeFlip = toShape.sample?.lumaInvert === true;
    }
    this.scrubProgress = v - i;
    const nearest = Math.round(v);
    if (nearest !== this.active) {
      this.active = nearest;
      this.callbacks.onShapeChange?.(this.shapes[nearest], nearest);
    }
    this.requestFrame();
  }

  /** 缓存命中或按需采样（goTo 与 scrub 共用） */
  private cloudOf(shape: MorphShape): { positions: Float32Array; shade: Float32Array; colors: Float32Array } | null {
    const cached = this.cache.get(shape.key);
    if (cached && this.cacheShapes.get(shape.key) === shape) return cached;
    const built = buildPointCloud(shape.source, {
      count: this.count,
      ...shape.sample,
    });
    if (!built) return null;
    const cloud = { positions: built.positions, shade: built.shade, colors: built.colors };
    this.cache.set(shape.key, cloud);
    this.cacheShapes.set(shape.key, shape);
    return cloud;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    document.addEventListener('visibilitychange', this.handleVisibility);
    this.reducedMotion.addEventListener?.('change', this.handleMotionChange);
    if (this.finePointer.matches) {
      this.canvas.addEventListener('pointermove', this.handlePointerMove);
      this.canvas.addEventListener('pointerleave', this.handlePointerLeave);
    }

    if ('IntersectionObserver' in window) {
      this.intersectionObserver = new IntersectionObserver(
        (entries) => {
          this.visible = entries[0]?.isIntersecting ?? true;
          if (this.visible) this.requestFrame();
          else this.cancelFrame();
        },
        { threshold: 0.08 },
      );
      this.intersectionObserver.observe(this.canvas);
    }
    if ('ResizeObserver' in window) {
      this.resizeObserver = new ResizeObserver(this.handleElementResize);
      this.resizeObserver.observe(this.canvas);
    }

    this.resize();
    this.requestFrame();
  }

  destroy(): void {
    this.running = false;
    this.cancelFrame();
    document.removeEventListener('visibilitychange', this.handleVisibility);
    this.reducedMotion.removeEventListener?.('change', this.handleMotionChange);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.intersectionObserver?.disconnect();
    this.intersectionObserver = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.cache.clear();
    this.cacheShapes.clear();
    this.shapes = [];
    this.started = false;
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    this.applySize(rect.width, rect.height);
  }

  private applySize(cssWidth: number, cssHeight: number): void {
    const width = Math.max(1, Math.round(cssWidth));
    const height = Math.max(1, Math.round(cssHeight));
    const pixelRatio = Math.min(window.devicePixelRatio || 1, this.options.maxPixelRatio);
    this.width = width;
    this.height = height;
    this.pixelRatio = pixelRatio;

    const backingWidth = Math.max(1, Math.round(width * pixelRatio));
    const backingHeight = Math.max(1, Math.round(height * pixelRatio));
    if (this.canvas.width !== backingWidth || this.canvas.height !== backingHeight) {
      this.canvas.width = backingWidth;
      this.canvas.height = backingHeight;
      this.gl.viewport(0, 0, backingWidth, backingHeight);
    }
    this.requestFrame();
  }

  private animate = (time: number): void => {
    this.frameHandle = 0;
    if (!this.started || document.hidden || !this.visible) return;

    /*
     * 滚动驱动模式：autoRotate 失效、进度由 scrub() 给出；
     * rAF 只负责维持怠速漂移与呼吸的生命感（可见时持续渲染）。
     */
    if (this.scrubActive) {
      this.render(time);
      if (!this.reducedMotion.matches && !this.paused) {
        this.frameHandle = requestAnimationFrame(this.animate);
      }
      return;
    }

    if (
      this.options.autoRotate &&
      !this.paused &&
      time >= this.nextSwitchAt &&
      time >= this.manualUntil
    ) {
      this.next();
      return;
    }

    this.render(time);
    const settled = time - this.transitionStart >= this.transitionDuration;
    if (!this.reducedMotion.matches && (!this.paused || !settled)) {
      this.frameHandle = requestAnimationFrame(this.animate);
    }
  };

  private requestFrame(): void {
    if (this.frameHandle || !this.started || document.hidden || !this.visible) return;
    if (this.reducedMotion.matches) {
      /* 静态模式只画落定帧：uProgress=1 + 漂移清零，位置精确等于目标形态 */
      this.render(performance.now(), true);
      return;
    }
    this.frameHandle = requestAnimationFrame(this.animate);
  }

  private cancelFrame(): void {
    if (this.frameHandle) cancelAnimationFrame(this.frameHandle);
    this.frameHandle = 0;
  }

  /** 两层绘制：大而淡的光晕先画、细亮的核心后画，加色混合叠加出「线条 + 泛光」 */
  private render(time: number, staticFrame = false): void {
    const gl = this.gl;
    const u = this.uniforms;
    if (!this.width || !this.height) return;

    /*
     * 静态帧必须直接落定到目标形态：此刻 time≈transitionStart，按公式算出的是
     * 过渡的起始帧 —— onShapeChange 已把目标形态通知出去，标签与画面会不一致
     * （Canvas 引擎里踩过同一个坑，见其 requestFrame 的注释）。
     * 滚动驱动模式的进度由 scrub() 写入 scrubProgress。
     */
    const progress = staticFrame
      ? 1
      : this.scrubActive
        ? this.scrubProgress
        : this.transitionDuration <= 0
          ? 1
          : clamp((time - this.transitionStart) / this.transitionDuration, 0, 1);
    const breathing = staticFrame ? 1 : 1 + Math.sin(time * 0.00052) * 0.006;

    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    /*
     * 混合模式按形态切换：稀疏形态（线稿/图标）用加色，重叠处叠亮成光核；
     * 满覆盖形态（照片，fullFrame / 顶点色）用 source-over —— 加色下满覆盖
     * 必然层层叠爆成白，1:1 色彩还原必须正常合成。
     * 输出都是预乘 alpha：source-over 即 (ONE, ONE_MINUS_SRC_ALPHA)。
     */
    gl.blendFunc(
      gl.ONE,
      this.vertexColor || this.fullFrameShape ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE,
    );
    gl.uniform1f(u.uVertexColor, this.vertexColor ? 1 : 0);
    gl.uniform1f(u.uShadeFlip, this.shadeFlip ? 1 : 0);

    gl.uniform1f(u.uProgress, progress);
    gl.uniform1f(u.uTime, time);
    gl.uniform1f(u.uScale, Math.min(this.width, this.height) * this.options.scaleFill);
    gl.uniform2f(u.uResolution, this.width, this.height);
    gl.uniform1f(u.uDrift, staticFrame ? 0 : this.currentDrift);
    gl.uniform1f(u.uPixelRatio, this.pixelRatio);
    gl.uniform2f(
      u.uPointer,
      this.pointerActive && !staticFrame ? this.pointerX : -1e5,
      this.pointerActive && !staticFrame ? this.pointerY : -1e5,
    );
    gl.uniform1f(u.uPointerRadius, Math.min(this.width, this.height) * 0.24);
    gl.uniform1f(u.uPointerPush, this.options.pointerPush);
    gl.uniform1f(u.uBreath, breathing);

    const [colorA, colorB] = this.options.palette;
    gl.uniform3f(u.uColorA, colorA[0] / 255, colorA[1] / 255, colorA[2] / 255);
    gl.uniform3f(u.uColorB, colorB[0] / 255, colorB[1] / 255, colorB[2] / 255);

    /* 光晕层：3.2 倍点径、低透明度，重叠处自己 accumulate 出柔光 */
    const glowAlpha = this.options.glowAlpha * this.options.glowStrength;
    if (glowAlpha > 0) {
      gl.uniform1f(u.uSizePx, this.options.dotRadius * this.dotScale * 3.2);
      gl.uniform1f(u.uAlpha, glowAlpha);
      gl.drawArrays(gl.POINTS, 0, this.count);
    }

    /* 核心层：细而亮，线条的清晰度由这一层决定 */
    gl.uniform1f(u.uSizePx, this.options.dotRadius * this.dotScale);
    gl.uniform1f(u.uAlpha, this.options.coreAlpha);
    gl.drawArrays(gl.POINTS, 0, this.count);

    gl.bindVertexArray(null);
  }
}

/**
 * GPU 引擎工厂：WebGL2 不可用时返回 null（而不是 throw），组件据此走 Canvas 2D 兜底。
 *
 * 先在离屏画布上探测能力再碰真画布 —— 上下文类型一旦拿到就不可更改，
 * 如果直接在真画布上 getContext('webgl2')，之后就没法再 getContext('2d') 兜底了。
 */
export function createParticleMorphGpu(
  canvas: HTMLCanvasElement,
  options: ParticleMorphGpuOptions = {},
): ParticleMorphGpu | null {
  if (typeof document === 'undefined' || !canvas.getContext) return null;
  const probe = document.createElement('canvas');
  if (!probe.getContext('webgl2')) return null;
  try {
    return new ParticleMorphGpu(canvas, options);
  } catch (error) {
    console.warn('[morph-gpu] init failed, falling back to canvas 2d', error);
    return null;
  }
}
