import Hls from 'hls.js'
import type { PlaylistLoaderConstructor } from 'hls.js'
import DPlayer, { type DPlayerOptions } from 'dplayer'

/**
 * DPlayer + hls.js customType 跨端装配骨架（desktop / tv 共用）。
 *
 * 期 3 抽离（见 docs/PLAYER-EXTRACT-NEXT-PLAN.md §Phase 3）:
 * - 共享:容器检查 / HLS / 直链探测 / options 基础 / customType 注册 / new DPlayer
 *   / hls 实例管理 / MANIFEST_PARSED 静音策略 / destroy 骨架（含 tv 缓冲事件清理）
 * - 端独有通过 hooks 注入:
 *   - extendOptions:desktop 注 danmaku + contextmenu,tv 不传
 *   - onMetadata:端独有 metadata 处理（seek / skip plan / playbackRate 应用 / quickSkip 状态）
 *   - onTimeUpdate:端独有时间逻辑（autoSkipOutro + 5s 节流 saveProgress + quickSkip 控制）
 *   - onFatalError:致命错误回调（默认 '播放出错'）
 *   - onEndedAutoPlayNext:onended 自动切下一集守卫（房员拒绝等）
 *   - 5 个 video 事件 hook（play/pause/waiting/playing/canplay）—— tv 用维护缓冲状态
 *
 * 端调用方负责:
 * - session token 管理（`++skipSession` 后传 sessionToken,composable 不维护 +1）
 * - saveProgress / persistProgress / switchEpisode / resolveAndPlay（端内函数,走 hooks 调）
 * - hasNextEpisode / autoPlayNext 守卫（端 onEndedAutoPlayNext 内判断）
 * - 端独有状态清理（清 videoEl setter / 清 introSkip cache / 端 session +1 等,destroy 后继续）
 */

/** 当前 accent CSS 变量值（读 :root --accent,SSR 安全） */
export function currentAccentColor(): string {
  if (typeof document === 'undefined') return '#b7daff'
  return getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#b7daff'
}

export interface DPlayerLoaderContext {
  player: DPlayer
  video: HTMLVideoElement
  isHls: boolean
  isDirect: boolean
  /** 初始 seek 值（createDPlayerLoader.seek 透传给 onMetadata 上下文） */
  seek: number
  /** 端管理的 session token（拒过期回调） */
  session: number
  /** 过完 proxyUrl 的播放 URL */
  url: string
}

export type ExtendOptions = (options: DPlayerOptions, ctx: { isHls: boolean }) => DPlayerOptions
export type OnMetadata = (ctx: DPlayerLoaderContext) => void
export type OnTimeUpdate = (ctx: DPlayerLoaderContext) => void
export type OnFatalError = (msg: string) => void
export type OnEndedAutoPlayNext = (ctx: DPlayerLoaderContext) => boolean
export type OnVideoEvent = () => void

export interface CreateDPlayerLoaderOptions {
  container: HTMLElement
  url: string
  /** 初始 seek 值;onloadedmetadata 后通过 ctx.seek 传给端 */
  seek?: number
  /** 端内代理;desktop 原样返回,tv 走 proxyUrl */
  proxyUrl: (url: string) => string
  adStripLoader: PlaylistLoaderConstructor | undefined
  /** 端独有 DPlayer options 扩展;desktop 注 danmaku + contextmenu,tv 不传 */
  extendOptions?: ExtendOptions
  /** onloadedmetadata 端独有处理。composable 第一步已设 playbackRate */
  onMetadata: OnMetadata
  /** ontimeupdate 端独有处理（autoSkipOutro + 5s saveProgress + quickSkip 等） */
  onTimeUpdate: OnTimeUpdate
  /** 致命错误回调;默认 '播放出错'。HLS 不支持 / 格式不支持时也走这里 */
  onFatalError?: OnFatalError
  /** onended 自动切下一集守卫;false 拒绝。端负责调 switchEpisode + resolveAndPlay */
  onEndedAutoPlayNext?: OnEndedAutoPlayNext
  /** 端管理的 session token（拒过期回调） */
  sessionToken: number
  /** 默认播放速率,默认 1.0;composable onloadedmetadata 第一步设到 video.playbackRate */
  defaultPlaybackRate?: number
  /** 主题色;默认 currentAccentColor() */
  accent?: string
  /** tv 用:video 事件钩子维持 playing/buffering 状态。desktop 不传 */
  onPlay?: OnVideoEvent
  onPause?: OnVideoEvent
  onWaiting?: OnVideoEvent
  onPlaying?: OnVideoEvent
  onCanPlay?: OnVideoEvent
}

export interface DPlayerLoader {
  player: DPlayer
  video: HTMLVideoElement
  isHls: boolean
  /**
   * 清理 hls/dplayer/video handlers（含 tv 缓冲事件）。
   * 端外层 destroyPlayer 继续清端资源(videoEl setter / introSkip cache / session +1 等)。
   */
  destroy(): void
}

export function createDPlayerLoader(opts: CreateDPlayerLoaderOptions): DPlayerLoader {
  const playbackUrl = opts.proxyUrl(opts.url)
  const isHls = playbackUrl.includes('.m3u8') || playbackUrl.includes('.mpd')
  const isDirect = /\.(?:mp4|webm|mkv|ogg|flv)/i.test(playbackUrl)

  if (isHls && !Hls.isSupported()) {
    opts.onFatalError?.('当前环境不支持 HLS 播放')
    throw new Error('当前环境不支持 HLS 播放')
  }
  if (!isHls && !isDirect) {
    opts.onFatalError?.('暂不支持此播放格式')
    throw new Error('暂不支持此播放格式')
  }

  let hlsInstance: Hls | null = null

  function startHls(video: HTMLVideoElement, url: string) {
    if (hlsInstance) {
      try { hlsInstance.destroy() } catch {}
      hlsInstance = null
    }
    const instance = new Hls({
      pLoader: opts.adStripLoader,
      // Electron 完整 Chromium / Capacitor WebView 都允许自动播放;先静音启动,装好流后再出声
      autoStartLoad: true,
    })
    hlsInstance = instance
    instance.on(Hls.Events.MANIFEST_PARSED, () => {
      video.muted = true
      video.play().catch(() => {})
      // 500ms 后取消静音(规避自动播放策略限制,desktop/tv 同款策略)
      setTimeout(() => { video.muted = false }, 500)
    })
    instance.on(Hls.Events.ERROR, (_e, data) => {
      if (data.fatal) opts.onFatalError?.('播放出错')
    })
    instance.loadSource(url)
    instance.attachMedia(video)
  }

  const baseOptions: DPlayerOptions = {
    container: opts.container,
    lang: 'zh-cn',
    theme: opts.accent ?? currentAccentColor(),
    autoplay: false,
    volume: 0.7,
    video: {
      url: playbackUrl,
      type: isHls ? 'customHls' : 'normal',
    },
  }

  const finalOptions = opts.extendOptions
    ? opts.extendOptions(baseOptions, { isHls })
    : baseOptions

  if (isHls) {
    // DPlayer 1.27.1 对 pluginOptions.hls 浅合并会丢弃 pLoader,导致广告过滤完全失效
    // 必须走 video.customType 自定义 HLS 驱动（hls.js 0.7.6 customHls 写法）
    finalOptions.video!.customType = {
      customHls: (video: HTMLVideoElement) => {
        startHls(video, playbackUrl)
      },
    }
  }

  const player = new DPlayer(finalOptions)
  const video = player.video
  const seek = opts.seek ?? 0

  // === 事件模板:composable 负责分发,端 hooks 负责端独有逻辑 ===
  video.onloadedmetadata = () => {
    video.playbackRate = opts.defaultPlaybackRate ?? 1.0
    opts.onMetadata({
      player, video, isHls, isDirect, seek, session: opts.sessionToken, url: playbackUrl,
    })
  }

  video.ontimeupdate = () => {
    opts.onTimeUpdate({
      player, video, isHls, isDirect, seek, session: opts.sessionToken, url: playbackUrl,
    })
  }

  video.onended = () => {
    if (opts.onEndedAutoPlayNext) {
      // 端自己决定是否切下一集 + 调 switchEpisode + resolveAndPlay
      opts.onEndedAutoPlayNext({
        player, video, isHls, isDirect, seek, session: opts.sessionToken, url: playbackUrl,
      })
    }
  }

  video.onerror = () => {
    opts.onFatalError?.('播放出错')
  }

  // tv 用:video 缓冲/播放事件维持 playing/buffering 状态
  if (opts.onPlay) video.onplay = opts.onPlay
  if (opts.onPause) video.onpause = opts.onPause
  if (opts.onWaiting) video.onwaiting = opts.onWaiting
  if (opts.onPlaying) video.onplaying = opts.onPlaying
  if (opts.onCanPlay) video.oncanplay = opts.onCanPlay

  function destroy() {
    if (hlsInstance) {
      try { hlsInstance.destroy() } catch {}
      hlsInstance = null
    }
    if (player) {
      try { player.destroy() } catch {}
    }
    video.removeAttribute('src')
    video.load()
    video.onloadedmetadata = null
    video.ontimeupdate = null
    video.onended = null
    video.onerror = null
    video.onplay = null
    video.onpause = null
    video.onwaiting = null
    video.onplaying = null
    video.oncanplay = null
  }

  return { player, video, isHls, destroy }
}
