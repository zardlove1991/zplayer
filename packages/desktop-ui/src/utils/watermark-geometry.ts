// watermark-geometry —— 去水印区域几何（desktop 播放页专属，2026-11-01）。
//
// 坐标系只有一个：归一化到「实际画面」——<video> 元素盒内 contain 后真正有内容的矩形
// （元素盒比例和视频内在比例不一致时盒内有黑边）。拖拽发生在元素盒上，落点、回显、
// 截图/GIF 补丁都必须穿过这层换算，区域才能在窗口缩放/全屏/换集间稳定，且显示层
// （CSS px）与 canvas（内在分辨率）用同一份归一化数据。
//
// 消费方：usePlayerWatermark（显示层覆盖 + 框选）、usePlayerCapture（截图）、
// gif-recorder（GIF 逐帧补丁）。applyWatermarkPatch 的 canvas 操作在 node 测试里用
// mock ctx 锁参数。

import type { WatermarkPatchMode, WatermarkRegion } from '@zplayer/shared/video'

/** 矩形（px）。contentRect 相对元素盒；regionToBoxPx 的返回值相对覆盖层（=元素盒）。 */
export interface RectPx {
  x: number
  y: number
  width: number
  height: number
}

/** 实际画面在元素盒内的矩形（contain：短边贴合，长边居中出黑边）。入参非法回零矩形。 */
export function contentRect(videoW: number, videoH: number, boxW: number, boxH: number): RectPx {
  if (!videoW || !videoH || !boxW || !boxH) return { x: 0, y: 0, width: 0, height: 0 }
  const scale = Math.min(boxW / videoW, boxH / videoH)
  const width = videoW * scale
  const height = videoH * scale
  return { x: (boxW - width) / 2, y: (boxH - height) / 2, width, height }
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v))
}

/** 元素盒内拖拽点 → 归一化画面坐标（黑边上的点钳到画面边缘） */
export function pointToNormalized(rect: RectPx, px: number, py: number): { x: number, y: number } {
  return {
    x: clamp01((px - rect.x) / rect.width),
    y: clamp01((py - rect.y) / rect.height),
  }
}

/** 拖拽起止两点 → 规整区域（负宽高翻正；入参应先经 pointToNormalized 钳位） */
export function regionFromPoints(a: { x: number, y: number }, b: { x: number, y: number }): WatermarkRegion {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  }
}

/** 归一化区域 → 元素盒内的像素矩形（rect.x 已含黑边偏移，region.x 只需乘内容宽高） */
export function regionToBoxPx(rect: RectPx, region: WatermarkRegion): RectPx {
  return {
    x: rect.x + region.x * rect.width,
    y: rect.y + region.y * rect.height,
    width: region.w * rect.width,
    height: region.h * rect.height,
  }
}

/** 模糊半径 = 画面高度固定比例（下限防小画面时几乎无效）。显示层传 CSS px 高、
 *  canvas 传所在空间的内容高，两边各自换算后视觉强度一致。 */
export const BLUR_HEIGHT_RATIO = 0.03
export function blurRadiusPx(contentHeightPx: number): number {
  return Math.max(4, contentHeightPx * BLUR_HEIGHT_RATIO)
}

/**
 * 擦除核：对 data（RGBA，w×h）内的区域 [rx, ry, rw, rh] 重建背景，原地写回。
 * v1 是 ffmpeg delogo 式「四向距离加权一次插值」——平缓背景无痕，但结构化背景（座椅
 * 靠背等明暗跨度大的内容）会拉出竖向条纹 + 磨砂贴片感（2026-11-03 真机反馈）。
 * v2 升级为**调和场求解**（拉普拉斯 inpaint）：内区像素迭代收敛到「四邻平均」的平衡态，
 * 与四条边界（Dirichlet）C0 连续——条纹消失、过渡自然；再叠两件：
 *   - 降采样求解：调和场低频，内区宽超 SOLVE_MAX_EDGE 时在缩小网格上解、双线性回填，
 *     大区域开销省一个数量级；
 *   - 纹理匹配噪点：按边界环亮度标准差注入微量**确定性**空间噪声（逐帧稳定不闪烁，
 *     平缓背景 std≈0 自动零噪点，动漫 ED 仍逐像素精确），消「磨砂」感。
 * warm-start：opts.warm 传上一帧内区解（iw*ih*4 RGBA，原地更新）——显示层逐帧复用，
 * 运动背景平滑重收敛；截图/GIF 状态化调用缺省冷启动。
 * 钳位契约同 v1：区域先钳到「留出 1px 边界」的内圈，缓冲某维不足 3px 直接放弃。
 */
export interface InpaintOptions {
  /** 上一帧内区解（iw*ih*4 RGBA，alpha 忽略/回填 255）——inpaintFill 原地更新，调用方持同一数组复用 */
  warm?: Uint8ClampedArray
  /** Gauss-Seidel 迭代次数，缺省 warm ? 12 : 24 */
  iterations?: number
}

/** 求解网格内区长边上限：调和场本身低频，降采样求解 + 双线性回填不损失观感 */
const SOLVE_MAX_EDGE = 320
/** 噪点幅度 = 边界环亮度标准差 × 比例（封顶防喧宾夺主） */
const INPAINT_GRAIN_RATIO = 0.3
const INPAINT_GRAIN_MAX = 6
/** 低于该幅值不注入——平缓背景保持逐像素精确 */
const INPAINT_GRAIN_FLOOR = 0.75

/** 确定性空间噪声（0..1）：固定 (x,y) 整数哈希，逐帧稳定不闪烁 */
function hash01(x: number, y: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** RGBA 源的子矩形 → RGB Float 网格面积均值降采样（sx0/sy0 为子矩形在源内原点） */
function downscaleToGrid(
  src: Uint8ClampedArray,
  sw: number,
  sx0: number,
  sy0: number,
  swn: number,
  shn: number,
  gw: number,
  gh: number,
): Float32Array {
  const grid = new Float32Array(gw * gh * 3)
  for (let dy = 0; dy < gh; dy++) {
    const fy0 = sy0 + (dy * shn) / gh
    const fy1 = sy0 + ((dy + 1) * shn) / gh
    const iy0 = Math.floor(fy0)
    const iy1 = Math.max(iy0 + 1, Math.min(sy0 + shn, Math.ceil(fy1)))
    for (let dx = 0; dx < gw; dx++) {
      const fx0 = sx0 + (dx * swn) / gw
      const fx1 = sx0 + ((dx + 1) * swn) / gw
      const ix0 = Math.floor(fx0)
      const ix1 = Math.max(ix0 + 1, Math.min(sx0 + swn, Math.ceil(fx1)))
      let r = 0, g = 0, b = 0, n = 0
      for (let y = iy0; y < iy1; y++) {
        let p = (y * sw + ix0) * 4
        for (let x = ix0; x < ix1; x++, p += 4) {
          r += src[p]
          g += src[p + 1]
          b += src[p + 2]
          n++
        }
      }
      const q = (dy * gw + dx) * 3
      grid[q] = r / n
      grid[q + 1] = g / n
      grid[q + 2] = b / n
    }
  }
  return grid
}

/** Gauss-Seidel 原地迭代：内区（[1..gw-2]×[1..gh-1]）收敛到四邻平均，边界（环）固定 */
function solveHarmonic(grid: Float32Array, gw: number, gh: number, iterations: number): void {
  const stride = gw * 3
  for (let it = 0; it < iterations; it++) {
    for (let y = 1; y < gh - 1; y++) {
      let p = (y * gw + 1) * 3
      for (let x = 1; x < gw - 1; x++, p += 3) {
        grid[p] = (grid[p - 3] + grid[p + 3] + grid[p - stride] + grid[p + stride]) * 0.25
        grid[p + 1] = (grid[p - 2] + grid[p + 4] + grid[p - stride + 1] + grid[p + stride + 1]) * 0.25
        grid[p + 2] = (grid[p - 1] + grid[p + 5] + grid[p - stride + 2] + grid[p + stride + 2]) * 0.25
      }
    }
  }
}

export function inpaintFill(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  opts?: InpaintOptions,
): void {
  if (!w || !h || rw <= 0 || rh <= 0) return
  // 钳位到「留出 1px 边界」的内圈（调用方按契约传 pad≥1 的区域，此处双保险防越界读写）
  const x0 = Math.max(1, Math.min(rx, w - 2))
  const y0 = Math.max(1, Math.min(ry, h - 2))
  // 缓冲某维不足 3px 时连「1px 内区 + 双侧边界」都放不下，直接放弃——不能用 max 把 x1
  // 抬回 x0 硬凑（w=2 时 bottom/right 采样会越过缓冲末端，读出 NaN → 写回夹 0 变黑线）
  if (x0 > w - 2 || y0 > h - 2) return
  const x1 = Math.min(Math.max(rx + rw - 1, x0), w - 2)
  const y1 = Math.min(Math.max(ry + rh - 1, y0), h - 2)
  const nx = x1 - x0 + 1
  const ny = y1 - y0 + 1
  const top = y0 - 1
  const bottom = y1 + 1
  const left = x0 - 1
  const right = x1 + 1

  // 预读边界环（Dirichlet 边界；写回只发生在内区，环读取全程有效）+ 环亮度统计（噪点幅度）
  const topS = new Float32Array(nx * 3)
  const botS = new Float32Array(nx * 3)
  let lumaSum = 0
  let lumaSqSum = 0
  let lumaN = 0
  const accLuma = (r: number, g: number, b: number) => {
    const l = 0.299 * r + 0.587 * g + 0.114 * b
    lumaSum += l
    lumaSqSum += l * l
    lumaN++
  }
  for (let i = 0; i < nx; i++) {
    const ti = (top * w + x0 + i) * 4
    const bi = (bottom * w + x0 + i) * 4
    topS[i * 3] = data[ti]
    topS[i * 3 + 1] = data[ti + 1]
    topS[i * 3 + 2] = data[ti + 2]
    botS[i * 3] = data[bi]
    botS[i * 3 + 1] = data[bi + 1]
    botS[i * 3 + 2] = data[bi + 2]
    accLuma(topS[i * 3], topS[i * 3 + 1], topS[i * 3 + 2])
    accLuma(botS[i * 3], botS[i * 3 + 1], botS[i * 3 + 2])
  }
  const leftS = new Float32Array(ny * 3)
  const rightS = new Float32Array(ny * 3)
  for (let j = 0; j < ny; j++) {
    const li = ((y0 + j) * w + left) * 4
    const ri = ((y0 + j) * w + right) * 4
    leftS[j * 3] = data[li]
    leftS[j * 3 + 1] = data[li + 1]
    leftS[j * 3 + 2] = data[li + 2]
    rightS[j * 3] = data[ri]
    rightS[j * 3 + 1] = data[ri + 1]
    rightS[j * 3 + 2] = data[ri + 2]
    accLuma(leftS[j * 3], leftS[j * 3 + 1], leftS[j * 3 + 2])
    accLuma(rightS[j * 3], rightS[j * 3 + 1], rightS[j * 3 + 2])
  }
  const lumaMean = lumaSum / lumaN
  const ringStd = Math.sqrt(Math.max(0, lumaSqSum / lumaN - lumaMean * lumaMean))
  // 噪点幅度：环纹理越丰富噪点越大（封顶），平缓背景自动为零
  const grainAmp = Math.min(INPAINT_GRAIN_MAX, ringStd * INPAINT_GRAIN_RATIO)
  const grain = grainAmp >= INPAINT_GRAIN_FLOOR ? grainAmp : 0

  // pass 1：四向距离加权插值作初值（写进 data 内区；贴边像素几乎全取边界值，无缝）
  const wLs = new Float32Array(nx)
  const wRs = new Float32Array(nx)
  const lrSums = new Float32Array(nx)
  for (let i = 0; i < nx; i++) {
    wLs[i] = 1 / (i + 1)
    wRs[i] = 1 / (nx - i)
    lrSums[i] = wLs[i] + wRs[i]
  }
  for (let j = 0; j < ny; j++) {
    const wT = 1 / (j + 1)
    const wB = 1 / (ny - j)
    const rowBase = ((y0 + j) * w + x0) * 4
    const lr = j * 3
    const lR = leftS[lr], lG = leftS[lr + 1], lB = leftS[lr + 2]
    const rR = rightS[lr], rG = rightS[lr + 1], rB = rightS[lr + 2]
    for (let i = 0; i < nx; i++) {
      const sum = lrSums[i] + wT + wB
      const p = rowBase + i * 4
      const q = i * 3
      data[p] = (wT * topS[q] + wB * botS[q] + wLs[i] * lR + wRs[i] * rR) / sum
      data[p + 1] = (wT * topS[q + 1] + wB * botS[q + 1] + wLs[i] * lG + wRs[i] * rG) / sum
      data[p + 2] = (wT * topS[q + 2] + wB * botS[q + 2] + wLs[i] * lB + wRs[i] * rB) / sum
    }
  }

  // pass 2：调和场求解。内区宽超上限 → 缩小网格上解（初值/边界随网格降采样），双线性回填
  const down = nx > SOLVE_MAX_EDGE
  const gwid = down ? SOLVE_MAX_EDGE : nx
  const ghei = down ? Math.max(1, Math.round(ny * SOLVE_MAX_EDGE / nx)) : ny
  const grid = down
    ? downscaleToGrid(data, w, x0 - 1, y0 - 1, nx + 2, ny + 2, gwid + 2, ghei + 2)
    : copyGridFromData(data, w, x0, y0, nx, ny)
  // warm-start：上一帧解（降采样后）覆盖网格内区——环永远用当前帧边界。alpha 哨兵：
  // 全新（全 0）warm 缓冲不作为初值（否则首帧丢掉 lerp 好初值、12 次迭代欠收敛），
  // 每次回填都把解写回 warm 并置 alpha=255，下一帧起才启用 warm 初值
  const warm = opts?.warm
  const warmOk = !!warm && warm.length >= nx * ny * 4
  const warmReady = warmOk && warm![3] === 255
  if (warmReady) {
    const warmInit = down
      ? downscaleToGrid(warm!, nx, 0, 0, nx, ny, gwid, ghei)
      : warm!
    for (let j = 0; j < ghei; j++) {
      for (let i = 0; i < gwid; i++) {
        const q = ((j + 1) * (gwid + 2) + i + 1) * 3
        const wq = down ? (j * gwid + i) * 3 : (j * nx + i) * 4
        grid[q] = warmInit[wq]
        grid[q + 1] = warmInit[wq + 1]
        grid[q + 2] = warmInit[wq + 2]
      }
    }
  }
  solveHarmonic(grid, gwid + 2, ghei + 2, opts?.iterations ?? (warmReady ? 12 : 24))

  // 回填内区（1:1 直拷 / 双线性上采样）+ 纹理噪点 + warm 更新
  for (let j = 0; j < ny; j++) {
    const gy = ghei === 1 ? 0 : (j * (ghei - 1)) / (ny - 1)
    const gyi = ghei === 1 ? 0 : Math.min(ghei - 2, Math.floor(gy))
    const fy = ghei === 1 ? 0 : gy - gyi
    for (let i = 0; i < nx; i++) {
      const gx = gwid === 1 ? 0 : (i * (gwid - 1)) / (nx - 1)
      const gxi = gwid === 1 ? 0 : Math.min(gwid - 2, Math.floor(gx))
      const fx = gwid === 1 ? 0 : gx - gxi
      const q00 = ((gyi + 1) * (gwid + 2) + gxi + 1) * 3
      const q10 = q00 + 3
      const q01 = q00 + (gwid + 2) * 3
      const q11 = q01 + 3
      const w00 = (1 - fx) * (1 - fy)
      const w10 = fx * (1 - fy)
      const w01 = (1 - fx) * fy
      const w11 = fx * fy
      const p = ((y0 + j) * w + x0 + i) * 4
      let r = grid[q00] * w00 + grid[q10] * w10 + grid[q01] * w01 + grid[q11] * w11
      let g = grid[q00 + 1] * w00 + grid[q10 + 1] * w10 + grid[q01 + 1] * w01 + grid[q11 + 1] * w11
      let b = grid[q00 + 2] * w00 + grid[q10 + 2] * w10 + grid[q01 + 2] * w01 + grid[q11 + 2] * w11
      if (grain > 0) {
        const nz = (hash01(x0 + i, y0 + j) * 2 - 1) * grain
        r += nz
        g += nz
        b += nz
      }
      data[p] = r
      data[p + 1] = g
      data[p + 2] = b
      if (warmOk) {
        const wq = (j * nx + i) * 4
        warm![wq] = r
        warm![wq + 1] = g
        warm![wq + 2] = b
        warm![wq + 3] = 255
      }
    }
  }
}

/** data 的「内区 + 1px 环」子矩形 → RGB Float 网格（1:1，无缩放） */
function copyGridFromData(
  data: Uint8ClampedArray,
  w: number,
  x0: number,
  y0: number,
  nx: number,
  ny: number,
): Float32Array {
  const gw = nx + 2
  const gh = ny + 2
  const grid = new Float32Array(gw * gh * 3)
  for (let j = 0; j < gh; j++) {
    let p = ((y0 - 1 + j) * w + (x0 - 1)) * 4
    let q = j * gw * 3
    for (let i = 0; i < gw; i++, p += 4, q += 3) {
      grid[q] = data[p]
      grid[q + 1] = data[p + 1]
      grid[q + 2] = data[p + 2]
    }
  }
  return grid
}

// ─── canvas 补丁（截图/GIF 消费）───

/** 模块级 scratch canvas（inpaint 在内在分辨率下处理再 blit，避免每帧建 canvas） */
let scratchCtx: CanvasRenderingContext2D | null = null
function defaultScratchProvider(bw: number, bh: number): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null
  if (!scratchCtx || scratchCtx.canvas.width !== bw || scratchCtx.canvas.height !== bh) {
    const c = document.createElement('canvas')
    c.width = bw
    c.height = bh
    scratchCtx = c.getContext('2d', { willReadFrequently: true })
  }
  return scratchCtx
}

/** 把归一化区域换算成内在分辨率的整数像素区（floor/ceil + 钳位到帧内）。显示层 canvas
 *  管线与 applyWatermarkPatch 共用，保证两边逐像素同源。 */
export function regionToIntrinsic(
  region: WatermarkRegion,
  vw: number,
  vh: number,
): { sx: number, sy: number, sw: number, sh: number } {
  // 非数值字段（sync 损坏数据）返回空区让调用方跳过——NaN 会穿透 Math.min/max
  // 一路带到 canvas 尺寸/getImageData 变成运行时异常，必须在源头拦下
  if (![region.x, region.y, region.w, region.h].every(Number.isFinite)) {
    return { sx: 0, sy: 0, sw: 0, sh: 0 }
  }
  const sx = Math.max(0, Math.min(vw - 1, Math.floor(region.x * vw)))
  const sy = Math.max(0, Math.min(vh - 1, Math.floor(region.y * vh)))
  const sw = Math.max(1, Math.min(vw - sx, Math.ceil(region.w * vw)))
  const sh = Math.max(1, Math.min(vh - sy, Math.ceil(region.h * vh)))
  return { sx, sy, sw, sh }
}

/**
 * canvas 补丁：对每个水印区域按 mode 处理。
 * - blur：clip 后以模糊滤镜重绘该区域（源/目标同向外扩一个模糊半径——blur 采样会越界，
 *   不外扩则区域边缘向透明渗色发暗）。
 * - inpaint（默认）：在内在分辨率的 scratch canvas 上（含 1px 真实边界环）跑 inpaintFill，
 *   再把内区 blit 到目标空间——截图 dest=内在分辨率（1:1）、GIF dest=降采样帧，视觉与
 *   显示层一致。scratchProvider 供 node 测试注入桩。
 */
export function applyWatermarkPatch(
  ctx: CanvasRenderingContext2D,
  video: { videoWidth: number, videoHeight: number },
  regions: WatermarkRegion[],
  destW: number,
  destH: number,
  mode: WatermarkPatchMode = 'inpaint',
  scratchProvider?: (bw: number, bh: number) => CanvasRenderingContext2D | null,
): void {
  const vw = video.videoWidth
  const vh = video.videoHeight
  if (!vw || !vh || !destW || !destH || !regions.length) return

  if (mode === 'blur') {
    const r = blurRadiusPx(destH)
    const pad = Math.ceil(r)
    const padSx = pad * (vw / destW)
    const padSy = pad * (vh / destH)
    for (const region of regions) {
      const sx = region.x * vw
      const sy = region.y * vh
      const sw = region.w * vw
      const sh = region.h * vh
      const dx = region.x * destW
      const dy = region.y * destH
      const dw = region.w * destW
      const dh = region.h * destH
      ctx.save()
      ctx.beginPath()
      ctx.rect(dx, dy, dw, dh)
      ctx.clip()
      ctx.filter = `blur(${r}px)`
      ctx.drawImage(
        video as unknown as CanvasImageSource,
        sx - padSx, sy - padSy, sw + padSx * 2, sh + padSy * 2,
        dx - pad, dy - pad, dw + pad * 2, dh + pad * 2,
      )
      ctx.restore()
    }
    return
  }

  // inpaint：内在分辨率擦除 → 内区 blit 到 dest
  const getScratch = scratchProvider ?? defaultScratchProvider
  for (const region of regions) {
    const { sx, sy, sw, sh } = regionToIntrinsic(region, vw, vh)
    if (sw <= 0 || sh <= 0) continue
    const px0 = Math.max(0, sx - 1)
    const py0 = Math.max(0, sy - 1)
    const bw = Math.min(vw - px0, sw + 1 + (sx - px0))
    const bh = Math.min(vh - py0, sh + 1 + (sy - py0))
    if (bw <= 0 || bh <= 0) continue
    const sctx = getScratch(bw, bh)
    if (!sctx) continue
    sctx.drawImage(video as unknown as CanvasImageSource, px0, py0, bw, bh, 0, 0, bw, bh)
    const img = sctx.getImageData(0, 0, bw, bh)
    inpaintFill(img.data, bw, bh, sx - px0, sy - py0, sw, sh)
    sctx.putImageData(img, 0, 0)
    // 只 blit 内区（1px 边界环不进输出）
    ctx.drawImage(
      sctx.canvas,
      sx - px0, sy - py0, sw, sh,
      region.x * destW, region.y * destH, region.w * destW, region.h * destH,
    )
  }
}
