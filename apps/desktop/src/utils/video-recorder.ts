/**
 * 播放器视频录制：MediaRecorder 实时录制 <video> 的 captureStream。
 *
 * 与 GIF 录制（滚动缓冲、事后编码）不同，这是实时管线——录多久就等多久，
 * 压缩由 Chromium 内部编码器完成（Electron 40 / Chromium 142 支持 MP4 封装，
 * isTypeSupported 探测不过则兜底 WebM）。大文件注意：10 分钟上限在 4Mbps
 * 下最坏 ~300MB，保存/分享走 IPC 整块传输，超长录制会有可感知的落盘耗时。
 */

export interface VideoRecordResult {
  blob: Blob
  mimeType: string
  ext: 'mp4' | 'webm'
}

// 当前 TS DOM lib 未收录 HTMLMediaElement.captureStream（Chromium 运行时有），补可选声明
declare global {
  interface HTMLMediaElement {
    captureStream?: (frameRequestRate?: number) => MediaStream
  }
}

export interface VideoRecorderOptions {
  /** 每 tick 回传录制时长（毫秒），驱动 UI 计时 */
  onTick?: (elapsedMs: number) => void
  /** 视频码率上限，默认 4Mbps（质量/体积折中） */
  videoBitsPerSecond?: number
}

/** 优先 MP4（H.264+AAC，微信/播放器通吃），全不支持再裸用 WebM */
const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return ''
  return MIME_CANDIDATES.find(c => MediaRecorder.isTypeSupported(c)) ?? ''
}

export class VideoRecorder {
  private recorder: MediaRecorder | null = null
  private stream: MediaStream | null = null
  private chunks: Blob[] = []
  private timer: ReturnType<typeof setInterval> | null = null

  get recording(): boolean {
    return this.recorder !== null && this.recorder.state === 'recording'
  }

  /** 开始录制；返回 null 表示环境不支持（无 captureStream / 无视频轨） */
  start(video: HTMLVideoElement, opts: VideoRecorderOptions = {}): VideoRecordResult['ext'] | null {
    this.dispose()
    if (typeof video.captureStream !== 'function') return null
    let stream: MediaStream
    try {
      stream = video.captureStream()
    }
    catch {
      return null
    }
    if (!stream.getVideoTracks().length) {
      stream.getTracks().forEach(t => t.stop())
      return null
    }
    const mimeType = pickMimeType()
    const bitrate = Math.max(1_000_000, opts.videoBitsPerSecond ?? 4_000_000)
    try {
      this.recorder = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: bitrate } : { videoBitsPerSecond: bitrate })
    }
    catch {
      stream.getTracks().forEach(t => t.stop())
      return null
    }
    this.stream = stream
    this.chunks = []
    this.recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) this.chunks.push(e.data)
    }
    // 1s timeslice 分片：崩溃/异常终止时已录部分不至于全丢
    this.recorder.start(1000)
    const startedAt = Date.now()
    this.timer = setInterval(() => opts.onTick?.(Date.now() - startedAt), 200)
    return mimeType.includes('mp4') ? 'mp4' : 'webm'
  }

  /** 停止并取回成片；无内容/失败返回 null。换集等被动中断走 dispose（不产生结果）。 */
  stop(): Promise<VideoRecordResult | null> {
    const rec = this.recorder
    if (!rec || rec.state === 'inactive') {
      this.dispose()
      return Promise.resolve(null)
    }
    this.clearTimer()
    return new Promise((resolve) => {
      rec.onstop = () => {
        const mimeType = rec.mimeType || 'video/webm'
        const blob = new Blob(this.chunks, { type: mimeType })
        this.dispose()
        resolve(blob.size > 0 ? { blob, mimeType, ext: mimeType.includes('mp4') ? 'mp4' : 'webm' } : null)
      }
      rec.onerror = () => {
        this.dispose()
        resolve(null)
      }
      try {
        rec.stop()
      }
      catch {
        this.dispose()
        resolve(null)
      }
    })
  }

  /** 丢弃一切（换集/卸载/取消时调用），不产生成片 */
  dispose(): void {
    this.clearTimer()
    if (this.recorder && this.recorder.state !== 'inactive') {
      try { this.recorder.stop() } catch {}
    }
    this.recorder = null
    this.stream?.getTracks().forEach(t => t.stop())
    this.stream = null
    this.chunks = []
  }

  private clearTimer() {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }
}
