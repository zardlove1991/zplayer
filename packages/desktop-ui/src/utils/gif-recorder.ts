/**
 * 播放器 GIF 录制：定时把 <video> 当前帧降采样抓成 RGBA 帧，存滚动缓冲。
 *
 * 语义是「保留刚刚过去的画面」：录制开始后持续抓帧，缓冲满了挤掉最旧帧，
 * stop() 时拿到的就是"最后 maxSeconds 秒"——用户看到名场面再点结束，
 * 不用提前预判。编码（gifenc）在 gif-encode.worker.ts 的 Web Worker 里做，
 * 这里只管抓帧，主线程每帧只付 drawImage + getImageData 的成本。
 */

import type { WatermarkPatchMode, WatermarkRegion } from '@zplayer/shared/video'
import { applyWatermarkPatch } from './watermark-geometry'

export interface GifFrame {
  /** RGBA 像素（getImageData().data.buffer，可 transfer） */
  data: ArrayBuffer
  width: number
  height: number
}

export interface GifRecorderOptions {
  /** 采样帧率，默认 10（GIF 足够流畅，帧数可控） */
  fps?: number
  /** 缓冲上限（秒），默认 12；超出后挤掉最旧帧 */
  maxSeconds?: number
  /** 长边像素上限，默认 480（编码耗时与体积的主导因素；竖屏也按长边缩） */
  maxEdge?: number
  /** 去水印区域（归一化，与显示层同源）：每帧 drawImage 后按 patchMode 打补丁。
   *  start 时快照定死——录制中途改区域会出现帧间闪烁 */
  regions?: WatermarkRegion[]
  /** 去水印处理方式（与显示层同源），start 时快照定死（同上理由） */
  patchMode?: WatermarkPatchMode
  /** 每次抓帧回调（参数 = 录制已进行毫秒数，驱动 UI 计时） */
  onTick?: (elapsedMs: number) => void
}

export interface GifCapture {
  frames: GifFrame[]
  fps: number
}

export class GifRecorder {
  private timer: ReturnType<typeof setInterval> | null = null
  private frames: GifFrame[] = []
  private canvas: HTMLCanvasElement | null = null
  private ctx: CanvasRenderingContext2D | null = null
  private fps = 10
  private maxFrames = 120
  private maxEdge = 480
  private regions: WatermarkRegion[] = []
  private patchMode: WatermarkPatchMode = 'inpaint'
  private onTick: ((elapsedMs: number) => void) | null = null
  private startedAt = 0
  private video: HTMLVideoElement | null = null

  get recording(): boolean {
    return this.timer !== null
  }

  start(video: HTMLVideoElement, opts: GifRecorderOptions = {}): void {
    this.dispose()
    this.video = video
    this.fps = Math.min(30, Math.max(2, opts.fps ?? 10))
    this.maxFrames = Math.max(1, Math.round((opts.maxSeconds ?? 12) * this.fps))
    this.maxEdge = Math.max(64, opts.maxEdge ?? 480)
    // 值快照（非引用）：注释承诺的「录制中途改区域不闪烁」不能依赖调用方全部整体替换
    // 数组的隐式纪律，原地 push/splice 一旦出现这里立刻免疫
    this.regions = [...(opts.regions ?? [])]
    this.patchMode = opts.patchMode ?? 'inpaint'
    this.onTick = opts.onTick ?? null
    this.startedAt = Date.now()
    // 定时器抖动对 GIF 无感（帧间隔均匀由编码端 delay 决定），不必上 rAF
    this.timer = setInterval(() => this.capture(), Math.round(1000 / this.fps))
  }

  /** 结束并取走缓冲（滚动语义：最后 maxSeconds 秒）。无画面返回 null。 */
  stop(): GifCapture | null {
    this.clearTimer()
    if (!this.frames.length) {
      this.video = null
      return null
    }
    const capture: GifCapture = { frames: this.frames, fps: this.fps }
    this.frames = []
    this.canvas = null
    this.ctx = null
    this.video = null
    return capture
  }

  /** 丢弃一切（换集/卸载时调用），不区分是否在录制 */
  dispose(): void {
    this.clearTimer()
    this.frames = []
    this.canvas = null
    this.ctx = null
    this.video = null
    this.onTick = null
  }

  private clearTimer() {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private capture() {
    this.onTick?.(Date.now() - this.startedAt)
    const video = this.video
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return
    // 长边限到 maxEdge，短边按比例（竖屏视频同样受限，防止帧内存爆炸）
    const scale = Math.min(1, this.maxEdge / Math.max(video.videoWidth, video.videoHeight))
    const w = Math.max(1, Math.round(video.videoWidth * scale))
    const h = Math.max(1, Math.round(video.videoHeight * scale))
    if (!this.canvas || this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas = document.createElement('canvas')
      this.canvas.width = w
      this.canvas.height = h
      this.ctx = this.canvas.getContext('2d', { willReadFrequently: true })
    }
    const ctx = this.ctx
    if (!ctx) return
    ctx.drawImage(video, 0, 0, video.videoWidth, video.videoHeight, 0, 0, w, h)
    try {
      // 去水印补丁在降采样后的帧空间打（区域归一化，按 patchMode 擦除/模糊）——与
      // getImageData 同 try：区域数据异常/canvas 运行时异常只丢该帧，不打断录制
      applyWatermarkPatch(ctx, video, this.regions, w, h, this.patchMode)
      const imageData = ctx.getImageData(0, 0, w, h)
      this.frames.push({ data: imageData.data.buffer, width: w, height: h })
      if (this.frames.length > this.maxFrames) this.frames.shift()
    }
    catch {
      // 跨域污染兜底：正常链路不会发生（能播的源 canvas 必然干净），静默跳过该帧
    }
  }
}
