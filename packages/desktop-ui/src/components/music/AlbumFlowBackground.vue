<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'

/**
 * Apple Music 式封面流体背景（原生 WebGL，零依赖）。
 *
 * 算法按逆向工程结论实现（aadishv.dev/music 对 Apple Music web 版的还原，
 * 与开源 AMLL 同思路）：
 *   - 封面图本身是颜色源：4 层不同尺寸（≈视口 25%/50%/80%/125%）的封面副本叠放；
 *   - 两大层原地缓慢自旋，两小层沿圆轨道游走；
 *   - 片元着色器对每层做 twist 扭转（旋转角随「距层心距离/层半径」的平方增长）；
 *   - mipmap LOD 偏置近似重度模糊；输出故意过饱和（Apple 同款做法）；
 *   - 暗角 + 全局压暗，保证歌词/控件可读。
 *   - 15 FPS 节流：慢速模糊层 15fps 足够顺滑（Apple 官方 web 版同款节流）。
 *
 * 兜底链：封面加载失败/缺失 → fallback 取色 blob 纹理；WebGL 不可用 →
 * 画布保持透明，底层 .room-sky 纯色渐变兜底。
 */

const props = withDefaults(defineProps<{
  /** 封面图片 URL；变化时重 build 纹理 */
  src?: string
  /** 封面不可用时的兜底取色（rgb()/#hex） */
  fallback?: string
}>(), {
  src: '',
  fallback: '#c8a87c',
})

const canvasRef = ref<HTMLCanvasElement | null>(null)

// ── 着色器 ──

const VERT = `
attribute vec2 aPos;
uniform vec2 uRes;
varying vec2 vPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
  vec2 frag = (aPos * 0.5 + 0.5) * uRes;
  vPos = (frag - 0.5 * uRes) / uRes.y;
}
`

const FRAG = `
precision mediump float;
varying vec2 vPos;
uniform sampler2D uTex;
uniform float uTime;
uniform float uAspect;
uniform float uBias;

mat2 rot(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

/* 单层封面副本：绕层心自旋 + twist 扭转后采样，CLAMP 越界回绕到边缘色 */
vec3 layer(vec2 p, float scale, vec2 center, float spin, float twistK) {
  vec2 local = rot(spin) * (p - center);
  float d = length(local) / scale;
  local = rot(twistK * d * d) * local;
  vec2 suv = local / (scale * 2.0) + 0.5;
  return texture2D(uTex, suv, uBias).rgb;
}

void main() {
  float t = uTime;
  // 两大层原地自旋，两小层沿圆轨道游走（逆向 Apple Music 的层结构）
  vec3 c = vec3(0.0);
  c += layer(vPos, 1.20, vec2(0.0), t * 0.021, -0.9);
  c += layer(vPos, 0.85, vec2(0.02, -0.03), t * 0.028, 1.1);
  c += layer(vPos, 0.50, vec2(cos(t * 0.053), sin(t * 0.041)) * 0.16, -t * 0.037, 1.6);
  c += layer(vPos, 0.28, vec2(cos(t * 0.071 + 2.1), sin(t * 0.063 + 1.2)) * 0.22, t * 0.049, -2.2);
  c *= 0.25;

  // Apple 故意过饱和让渐变更鲜活
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(lum), c, 1.45);

  // 暗角 + 全局压暗：中心透出色彩，边缘沉入深色保证前景可读
  vec2 vuv = vec2(vPos.x / uAspect + 0.5, vPos.y + 0.5);
  float vig = smoothstep(1.05, 0.30, distance(vec2(vuv.x * uAspect, vuv.y), vec2(uAspect * 0.5, 0.5)));
  c *= 0.30 + 0.70 * vig;
  c *= 0.62;
  gl_FragColor = vec4(c, 1.0);
}
`

// ── WebGL 引擎 ──

const TEX_SIZE = 256
/** 慢速模糊层 15fps 足够顺滑（Apple web 版同款节流） */
const FPS_MS = 1000 / 15
const DPR_CAP = 1.25
/** mipmap LOD 偏置：256px 纹理 +4 级 ≈ 16px 有效分辨率的重度模糊 */
const BLUR_BIAS = 4.0

let gl: WebGLRenderingContext | null = null
let program: WebGLProgram | null = null
let texture: WebGLTexture | null = null
let uResLoc: WebGLUniformLocation | null = null
let uTimeLoc: WebGLUniformLocation | null = null
let uAspectLoc: WebGLUniformLocation | null = null
let uBiasLoc: WebGLUniformLocation | null = null

const texCanvas = document.createElement('canvas')
texCanvas.width = TEX_SIZE
texCanvas.height = TEX_SIZE
const texCtx = texCanvas.getContext('2d')

let rafId = 0
let lastPaintAt = 0
let lastFrameAt = 0
let accTime = 0
let cssW = 0
let cssH = 0
let resizeObserver: ResizeObserver | null = null

const reducedMotion = typeof window !== 'undefined'
  && !!window.matchMedia
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches

function parseRgb(input: string): [number, number, number] {
  const s = input.trim()
  if (s.startsWith('#')) {
    const v = s.slice(1)
    const full = v.length === 3 ? v.split('').map(c => c + c).join('') : v
    const n = parseInt(full, 16)
    if (!Number.isNaN(n)) return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  const m = s.match(/-?\d+(?:\.\d+)?/g)
  if (m && m.length >= 3) return [Number(m[0]), Number(m[1]), Number(m[2])]
  return [200, 168, 124]
}

/** 1x1 深色占位纹理：纹理未就绪时也有合法采样源 */
function uploadPlaceholder() {
  if (!gl || !texture) return
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([10, 10, 14, 255]))
}

function uploadTexture() {
  if (!gl || !texture) return
  gl.bindTexture(gl.TEXTURE_2D, texture)
  // RGB 行 24 字节非 4 对齐，放宽对齐要求
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texCanvas)
  gl.generateMipmap(gl.TEXTURE_2D)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
}

/** 封面不可用时：取色为底，叠 6 个柔边色 blob 的伪封面纹理 */
function paintFallbackTexture() {
  if (!texCtx) return
  const [r, g, b] = parseRgb(props.fallback)
  const at = (v: number) => Math.round(Math.min(255, Math.max(0, v)))
  texCtx.filter = 'none'
  texCtx.fillStyle = `rgb(${at(r * 0.16)},${at(g * 0.16)},${at(b * 0.18)})`
  texCtx.fillRect(0, 0, TEX_SIZE, TEX_SIZE)
  const blobs: Array<[number, number, number, number, number, number]> = [
    // x, y, 半径, r, g, b（暖化/冷化/深化取色，制造层次）
    [0.22, 0.28, 0.34, r * 1.25 + 25, g * 0.9, b * 0.72],
    [0.78, 0.24, 0.30, r * 0.72, g * 0.9 + 15, b * 1.15 + 12],
    [0.62, 0.74, 0.38, r * 1.4 + 30, g * 1.05, b * 0.8],
    [0.16, 0.80, 0.28, r * 0.5, g * 0.55, b * 0.72],
    [0.46, 0.50, 0.30, r * 0.95, g * 1.2 + 20, b * 1.25 + 25],
    [0.88, 0.62, 0.24, r * 0.35, g * 0.4, b * 0.55],
  ]
  for (const [x, y, rad, br, bg, bb] of blobs) {
    const grad = texCtx.createRadialGradient(x * TEX_SIZE, y * TEX_SIZE, 0, x * TEX_SIZE, y * TEX_SIZE, rad * TEX_SIZE)
    grad.addColorStop(0, `rgba(${at(br)},${at(bg)},${at(bb)},0.85)`)
    grad.addColorStop(1, `rgba(${at(br)},${at(bg)},${at(bb)},0)`)
    texCtx.fillStyle = grad
    texCtx.fillRect(0, 0, TEX_SIZE, TEX_SIZE)
  }
  uploadTexture()
}

/** 封面 → 过饱和 → 纹理；跨域失败走 fallback（与 MusicPlayer extractColor 同策略） */
let textureGen = 0
function buildCoverTexture(src: string) {
  if (!src) {
    textureGen += 1 // 作废在途封面加载，防止旧图覆盖 fallback
    paintFallbackTexture()
    return
  }
  // 世代守卫：快速切歌时旧封面晚到不得覆盖新封面纹理
  const gen = ++textureGen
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.onload = () => {
    if (gen !== textureGen || !texCtx) return
    texCtx.filter = 'saturate(1.7) brightness(1.06)'
    texCtx.drawImage(img, 0, 0, TEX_SIZE, TEX_SIZE)
    texCtx.filter = 'none'
    uploadTexture()
  }
  img.onerror = () => {
    if (gen === textureGen) paintFallbackTexture()
  }
  img.src = src
}

function compileShader(type: number, source: string): WebGLShader | null {
  if (!gl) return null
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn('[album-flow] shader compile failed:', gl.getShaderInfoLog(shader))
    gl.deleteShader(shader)
    return null
  }
  return shader
}

function initWebGL(): boolean {
  const canvas = canvasRef.value
  if (!canvas) return false
  gl = canvas.getContext('webgl', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'low-power',
  })
  if (!gl) return false

  const vs = compileShader(gl.VERTEX_SHADER, VERT)
  const fs = compileShader(gl.FRAGMENT_SHADER, FRAG)
  if (!vs || !fs) return false
  program = gl.createProgram()
  if (!program) return false
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('[album-flow] program link failed:', gl.getProgramInfoLog(program))
    return false
  }
  gl.useProgram(program)

  // 全屏三角形
  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const aPos = gl.getAttribLocation(program, 'aPos')
  gl.enableVertexAttribArray(aPos)
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)

  uResLoc = gl.getUniformLocation(program, 'uRes')
  uTimeLoc = gl.getUniformLocation(program, 'uTime')
  uAspectLoc = gl.getUniformLocation(program, 'uAspect')
  uBiasLoc = gl.getUniformLocation(program, 'uBias')

  texture = gl.createTexture()
  uploadPlaceholder()
  buildCoverTexture(props.src)
  return true
}

function resize() {
  const canvas = canvasRef.value
  if (!canvas || !gl) return
  const rect = canvas.getBoundingClientRect()
  if (rect.width < 1 || rect.height < 1) return
  cssW = Math.round(rect.width)
  cssH = Math.round(rect.height)
  const w = Math.round(cssW * Math.min(window.devicePixelRatio || 1, DPR_CAP))
  const h = Math.round(cssH * Math.min(window.devicePixelRatio || 1, DPR_CAP))
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
}

function draw() {
  if (!gl || !program) return
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
  gl.uniform2f(uResLoc, gl.drawingBufferWidth, gl.drawingBufferHeight)
  gl.uniform1f(uAspectLoc, cssH > 0 ? cssW / cssH : 1)
  gl.uniform1f(uTimeLoc, accTime)
  gl.uniform1f(uBiasLoc, BLUR_BIAS)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
}

function frame(now: number) {
  rafId = requestAnimationFrame(frame)
  if (now - lastPaintAt < FPS_MS) return
  const dt = Math.min(0.1, Math.max(0, (now - lastFrameAt) / 1000))
  lastFrameAt = now
  lastPaintAt = now
  // 时间在绘制时才累积：节流不会让流动相位跳变
  accTime += dt
  draw()
}

function startLoop() {
  if (rafId || reducedMotion) return
  lastFrameAt = performance.now()
  lastPaintAt = 0
  rafId = requestAnimationFrame(frame)
}

function stopLoop() {
  if (rafId) cancelAnimationFrame(rafId)
  rafId = 0
}

const handleResize = () => {
  resize()
  if (reducedMotion) draw()
}

const handleVisibility = () => {
  if (document.hidden) stopLoop()
  else startLoop()
}

onMounted(() => {
  resize()
  if (!initWebGL()) {
    // WebGL 不可用：隐藏画布，.room-sky 兜底
    if (canvasRef.value) canvasRef.value.style.display = 'none'
    return
  }
  resize()
  draw()
  if ('ResizeObserver' in window) {
    resizeObserver = new ResizeObserver(handleResize)
    resizeObserver.observe(canvasRef.value!)
  }
  document.addEventListener('visibilitychange', handleVisibility)
  if (reducedMotion) draw()
  else startLoop()
})

onUnmounted(() => {
  stopLoop()
  document.removeEventListener('visibilitychange', handleVisibility)
  resizeObserver?.disconnect()
  resizeObserver = null
  if (gl) {
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    gl = null
  }
  program = null
  texture = null
})

watch(() => props.src, (src) => {
  if (gl && texture) buildCoverTexture(src)
})
</script>

<template>
  <canvas ref="canvasRef" class="flow-canvas" aria-hidden="true" />
</template>

<style scoped>
.flow-canvas {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
