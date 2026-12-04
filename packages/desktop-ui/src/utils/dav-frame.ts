// WebDAV 视频首帧抽取：用一个隐藏 <video> seek 到片头附近，画到 canvas 取 JPEG。
// 代理响应必须带 Access-Control-Allow-Origin，且 crossOrigin 要在 src 之前设置，
// 否则 canvas 被污染、toDataURL 抛异常。
//
// 输出必须是 2:3（海报比例）：媒体墙卡片是 2:3 竖版，若这里出 16:9，
// CSS 的 object-fit: cover 会把画面竖切——16:9 塞进 2:3 后只剩中间约 38% 宽度，
// 两侧各裁掉三成（2026-12-05 实测：横版画面被切成竖条）。
// 所以这里直接出竖版海报：画面完整 contain 居中（不裁任何内容）+ 放大模糊的背景填充四周。
const DEFAULT_TIMEOUT_MS = 15_000
const FRAME_WIDTH = 320
const FRAME_HEIGHT = 480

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

  const vw = video.videoWidth || FRAME_WIDTH
  const vh = video.videoHeight || FRAME_HEIGHT

  // 1) 深色底：blur 不可用（老内核 / canvas filter 未实现）时也不透明，不会出现透明格
  ctx.fillStyle = '#12141a'
  ctx.fillRect(0, 0, FRAME_WIDTH, FRAME_HEIGHT)

  // 2) 背景：画面按 cover 放大铺满 + 模糊压暗（多放大 25% 让模糊边界落在画布外，避免边缘半透明）
  const bgScale = Math.max(FRAME_WIDTH / vw, FRAME_HEIGHT / vh) * 1.25
  const bgW = vw * bgScale
  const bgH = vh * bgScale
  const prevFilter = ctx.filter
  try {
    ctx.filter = 'blur(22px) brightness(0.45)'
  }
  catch {
    /* 不支持 ctx.filter：退化为纯深色底（前景仍完整） */
  }
  try {
    ctx.drawImage(video, (FRAME_WIDTH - bgW) / 2, (FRAME_HEIGHT - bgH) / 2, bgW, bgH)
  }
  finally {
    try { ctx.filter = prevFilter } catch { /* 忽略还原失败 */ }
  }

  // 3) 前景：完整画面 contain 居中——绝不裁切内容（2:3 海报的关键约束）
  const fgScale = Math.min(FRAME_WIDTH / vw, FRAME_HEIGHT / vh)
  const fgW = vw * fgScale
  const fgH = vh * fgScale
  ctx.drawImage(video, (FRAME_WIDTH - fgW) / 2, (FRAME_HEIGHT - fgH) / 2, fgW, fgH)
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
