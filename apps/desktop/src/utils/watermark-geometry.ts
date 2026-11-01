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
 * delogo 式擦除核（ffmpeg vf_delogo 同思路）：对 data（RGBA，w×h）内的区域
 * [rx, ry, rw, rh] 逐像素用四条紧邻边界（ry-1 行 / ry+rh 行 / rx-1 列 / rx+rw 列——
 * 调用方保证都在缓冲内）按距离倒数加权插值重建，原地写回。文字被「抠掉」而非糊住；
 * 平缓背景近乎无痕，复杂背景留下随内容移动的轻微涂抹。alpha 通道不动。
 * 权重：贴边像素几乎全取边界值（无缝），往中心四向权重趋平。
 */
export function inpaintFill(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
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

  // 预读边界采样（写回只发生在内区，边界像素读取全程有效，无数据竞争）
  const topS = new Float32Array(nx * 3)
  const botS = new Float32Array(nx * 3)
  for (let i = 0; i < nx; i++) {
    const ti = (top * w + x0 + i) * 4
    const bi = (bottom * w + x0 + i) * 4
    topS[i * 3] = data[ti]
    topS[i * 3 + 1] = data[ti + 1]
    topS[i * 3 + 2] = data[ti + 2]
    botS[i * 3] = data[bi]
    botS[i * 3 + 1] = data[bi + 1]
    botS[i * 3 + 2] = data[bi + 2]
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
  }

  // 每列的左右权重只随 i 变，提出循环外
  const wLs = new Float32Array(nx)
  const wRs = new Float32Array(nx)
  const sums = new Float32Array(nx) // 占位：sum 依赖 wT/wB（随行变），只预存 wL+wR
  for (let i = 0; i < nx; i++) {
    wLs[i] = 1 / (i + 1)
    wRs[i] = 1 / (nx - i)
    sums[i] = wLs[i] + wRs[i]
  }

  for (let j = 0; j < ny; j++) {
    const wT = 1 / (j + 1)
    const wB = 1 / (ny - j)
    const rowBase = ((y0 + j) * w + x0) * 4
    const lr = j * 3
    const lR = leftS[lr], lG = leftS[lr + 1], lB = leftS[lr + 2]
    const rR = rightS[lr], rG = rightS[lr + 1], rB = rightS[lr + 2]
    for (let i = 0; i < nx; i++) {
      const sum = sums[i] + wT + wB
      const p = rowBase + i * 4
      const q = i * 3
      data[p] = (wT * topS[q] + wB * botS[q] + wLs[i] * lR + wRs[i] * rR) / sum
      data[p + 1] = (wT * topS[q + 1] + wB * botS[q + 1] + wLs[i] * lG + wRs[i] * rG) / sum
      data[p + 2] = (wT * topS[q + 2] + wB * botS[q + 2] + wLs[i] * lB + wRs[i] * rB) / sum
    }
  }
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
