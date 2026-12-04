// WebDAV 视频首帧抽取：用一个隐藏 <video> seek 到片头附近，画到 canvas 取 JPEG。
// 代理响应必须带 Access-Control-Allow-Origin，且 crossOrigin 要在 src 之前设置，
// 否则 canvas 被污染、toDataURL 抛异常。
const DEFAULT_TIMEOUT_MS = 15_000
const FRAME_WIDTH = 320
const FRAME_HEIGHT = 180

/** 取 15% 时长做封面帧，夹在 3–30 秒（太短从 3s 起，太长最多 30s）。 */
export function clampSeekTime(duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 3
  return Math.min(30, Math.max(3, duration * 0.15))
}

function drawFrame(video: HTMLVideoElement): string {
  const canvas = document.createElement('canvas')
  canvas.width = FRAME_WIDTH
  canvas.height = FRAME_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas 2d context unavailable')

  // contain 留黑边，避免拉伸变形
  const vw = video.videoWidth || FRAME_WIDTH
  const vh = video.videoHeight || FRAME_HEIGHT
  const scale = Math.min(FRAME_WIDTH / vw, FRAME_HEIGHT / vh)
  const dw = vw * scale
  const dh = vh * scale
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, FRAME_WIDTH, FRAME_HEIGHT)
  ctx.drawImage(video, (FRAME_WIDTH - dw) / 2, (FRAME_HEIGHT - dh) / 2, dw, dh)
  return canvas.toDataURL('image/jpeg', 0.72)
}

/**
 * 抽一帧并返回 data URL；任何失败（解码、超时、canvas 污染）都返回 null，不抛错。
 */
export function extractVideoFrame(
  src: string,
  opts: { timeoutMs?: number } = {},
): Promise<string | null> {
  return new Promise((resolve) => {
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const video = document.createElement('video')
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const cleanup = () => {
      if (timer) clearTimeout(timer)
      video.removeEventListener('error', onError)
      video.removeEventListener('loadedmetadata', onLoaded)
      video.removeEventListener('seeked', onSeeked)
      video.removeAttribute('src')
      try { video.load() } catch { /* 清理失败无所谓 */ }
      video.remove()
    }

    const finish = (result: string | null) => {
      if (done) return
      done = true
      cleanup()
      resolve(result)
    }

    const capture = () => {
      try { finish(drawFrame(video)) }
      catch { finish(null) }
    }

    const onError = () => finish(null)

    const onSeeked = () => {
      // 不能用 requestVideoFrameCallback：抽帧的 <video> 是隐藏且暂停的，
      // 元素不进合成器、不会呈现新帧，rVFC 在真实 Chromium 里永远不回调，
      // 只会拖到 15s 超时（表现为媒体墙永远只有图标、没有首帧）。
      // seeked 触发时目标帧已解码，直接绘制即可。
      if (video.readyState >= 2) {
        capture()
        return
      }
      video.addEventListener('loadeddata', capture, { once: true })
    }

    const onLoaded = () => {
      video.currentTime = clampSeekTime(video.duration)
    }

    video.addEventListener('error', onError)
    video.addEventListener('loadedmetadata', onLoaded)
    video.addEventListener('seeked', onSeeked)
    // crossOrigin 必须在 src 之前设置
    video.muted = true
    video.preload = 'metadata'
    video.crossOrigin = 'anonymous'
    // 不用 display:none：部分 Chromium 版本对不可见媒体节流解码。
    // 移出视口 + 透明 + 1px 足以隐藏，同时保留正常解码路径。
    video.style.position = 'fixed'
    video.style.left = '-9999px'
    video.style.top = '0'
    video.style.width = '1px'
    video.style.height = '1px'
    video.style.opacity = '0'
    video.style.pointerEvents = 'none'
    document.body.appendChild(video)

    timer = setTimeout(() => finish(null), timeoutMs)
    video.src = src
  })
}