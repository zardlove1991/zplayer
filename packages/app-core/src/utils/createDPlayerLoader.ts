// hls.js / dplayer 的「值」必须在调用时动态 import：本模块被 Player.vue / MiniVideoPlayer
// 等静态引用，顶部 import 会把两个播放器大件拖进首屏 chunk（约 1.5MB+）。
// 类型引用走 import type（编译期擦除，不影响 bundle）。
// describeHlsError 是 shared/video 的纯文案函数（app-core views 已有 barrel 先例），
// 不引入播放器大件。
import { describeHlsError } from '@zplayer/shared/video'
import { getAppPlatform } from '../platform/context'
import type { PlaylistLoaderConstructor } from 'hls.js'
import type HlsJs from 'hls.js'
import type DPlayer from 'dplayer'
import type { DPlayerOptions } from 'dplayer'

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
 *   - onEnded:onended 无条件先行钩子（端内 saveProgress / 状态复位,不依赖是否切下一集）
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

export type ExtendOptions = (options: DPlayerOptions, ctx: { isHls: boolean }) => DPlayerOptions | Promise<DPlayerOptions>
export type OnMetadata = (ctx: DPlayerLoaderContext) => void
export type OnTimeUpdate = (ctx: DPlayerLoaderContext) => void
export type OnFatalError = (msg: string) => void
export type OnEnded = (ctx: DPlayerLoaderContext) => void
export type OnEndedAutoPlayNext = (ctx: DPlayerLoaderContext) => boolean
export type OnVideoEvent = () => void

/** hls 致命错误的结构化上报（批次 D）：决策器在调用方（usePlaybackRecovery），loader 只透传不解释。 */
export interface HlsErrorDetail {
  /** hls.js ErrorTypes 字面量：'networkError' | 'mediaError' | 'otherError' */
  type: string
  /** hls.js ErrorDetails 字面量（manifestLoadError / fragLoadError / …） */
  details: string
  /** 人话文案（shared describeHlsError） */
  message: string
  /** HTTP 状态码（hls.js data.response.code，仅 networkError 类携带；MarcoMovie 借鉴 S5） */
  httpStatus?: number
}

/**
 * hls 恢复动作（由 loader 封装，**hls 实例不外泄**）：
 * 内部沿用 loader 的过期会话守卫（destroyed / hlsInstance 已被替换），迟到动作静默丢弃。
 */
export interface HlsRecoveryActions {
  /** 延时重载播放列表（不重建实例）；delayMs=0 立即。 */
  startLoad(delayMs: number): void
  /** 媒体恢复链：swapAudio=true 时先 swapAudioCodec 再 recoverMediaError（hls.js 官方推荐链）。 */
  recoverMedia(swapAudio: boolean): void
}

export type OnHlsError = (detail: HlsErrorDetail, actions: HlsRecoveryActions) => void
export type OnHealthy = (kind: 'frag-loaded' | 'frag-buffered') => void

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
  /** 致命错误回调;默认 '播放出错'。HLS 不支持 / 格式不支持时也走这里。
   * 注入 onHlsError 后 **hls 路径不再走本回调**（含 video.onerror 元素级重复通知，
   * 见下方 onerror 处理；决策与提示由 onHlsError 侧接管），本回调继续服务非 hls
   * 环境（不支持 HLS / 格式不识别）与未注入方。 */
  onFatalError?: OnFatalError
  /**
   * hls 致命错误的结构化上报 + 恢复动作（批次 D）。注入后 hls fatal 全部走这里，
   * 退避重试 / 媒体恢复 / 换源决策由调用方（PlaybackRecovery 决策器）做。
   */
  onHlsError?: OnHlsError
  /**
   * 播放链路健康信号（批次 D）：frag-loaded = 分片取回（网络或缓存命中），
   * frag-buffered = 分片真正进 MSE buffer（视频轨可渲染，「黑屏有声」假死判愈的唯一信号）。
   */
  onHealthy?: OnHealthy
  /** onended 端独有处理（无条件先于自动连播判断）。端内 saveProgress 等:
   * 最后一集 / autoPlayNext 关闭时不会切集,进度只能靠这里落盘（timeupdate 5s 节流会停在 ~99%） */
  onEnded?: OnEnded
  /** onended 自动切下一集守卫;false 拒绝。端负责调 switchEpisode + resolveAndPlay */
  onEndedAutoPlayNext?: OnEndedAutoPlayNext
  /** 端管理的 session token（拒过期回调） */
  sessionToken: number
  /**
   * 播放类型提示。默认 'auto'（按 URL 扩展名猜）。
   * 本地文件 / WebDAV 的代理 URL 不带扩展名（`/dav?...`），猜不出来时必须显式告知：
   * - 'direct'：普通文件直链（mp4/mkv/mov…），DPlayer 原生播放；
   * - 'hls'：m3u8 清单，交给 hls.js。
   */
  kind?: 'auto' | 'direct' | 'hls'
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
  /** DPlayer 内置 hotkey（Space/←→/↑↓，document 级、player.focus 时生效）。默认 true。
   * 端播放页有自己的快捷键层时必须传 false：两层同时 toggle 会互相抵消
   * （document 先于 window 冒泡——DPlayer 暂停后端 handler 又 play 回去，空格看似失效）。 */
  hotkey?: boolean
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

/** URL 启发式 HLS 判定（.m3u8/.mpd 后缀）。端侧其它需要猜类型的地方统一用这个，别再散写 includes */
export function looksLikeHls(url: string): boolean {
  return url.includes('.m3u8') || url.includes('.mpd')
}

export async function createDPlayerLoader(opts: CreateDPlayerLoaderOptions): Promise<DPlayerLoader> {
  // 播放器大件按需加载（见文件头注释）；两个 import 并行
  const [{ default: Hls }, { default: DPlayer }] = await Promise.all([
    import('hls.js'),
    import('dplayer'),
  ])

  const rawUrl = opts.proxyUrl(opts.url)
  // 代理 URL（/dav?... /media?path=...）路径里没有扩展名，只能由调用方按源文件名告知类型；
  // 本地文件常见的 mov/m4v 也归入直链，避免被盲试成 HLS。
  let isHls = opts.kind === 'hls' ? true : opts.kind === 'direct' ? false : looksLikeHls(rawUrl)
  const isDirect = opts.kind === 'direct' || /\.(?:mp4|m4v|webm|mkv|ogg|flv|mov)/i.test(rawUrl)

  // P3 媒体资源桥（Tauri 等 forceNetworkBridge 壳）：媒体请求全量改写到
  // zplayerstream 协议（Rust reqwest 代取，Range + 策略 Referer/UA）。检测用原 URL
  // （.m3u8 扩展名/格式判断），改写只对 http(s) 生效（本地/缓存协议原样放行）。
  const mediaStream = getAppPlatform().mediaStreamUrl
  const playbackUrl = mediaStream && /^https?:\/\//i.test(rawUrl) ? mediaStream(rawUrl) : rawUrl

  if (isHls && !Hls.isSupported()) {
    opts.onFatalError?.('当前环境不支持 HLS 播放')
    throw new Error('当前环境不支持 HLS 播放')
  }
  if (!isHls && !isDirect) {
    // 无扩展名地址不再直接判死：上游解析链可能漏掉「播放页」转直链（jisu 系包装页），
    // 或地址本身就是无扩展名的 m3u8。Hls 可用时按 HLS 尝试——hls.js 拉到非 HLS 内容
    // 会走 fatal error → 端错误遮罩（可重试/换源）；无 Hls 环境维持原报错。
    if (!Hls.isSupported()) {
      opts.onFatalError?.('暂不支持此播放格式')
      throw new Error('暂不支持此播放格式')
    }
    isHls = true
  }

  let hlsInstance: HlsJs | null = null
  // destroy 后 in-flight 的致命错误不再上抛（端已切集/卸载,旧实例回调属过期会话）
  let destroyed = false

  function startHls(video: HTMLVideoElement, url: string) {
    if (hlsInstance) {
      try { hlsInstance.destroy() } catch {}
      hlsInstance = null
    }
    // 媒体资源桥：动态子类包一层 load()（先改写 context.url 再走原 loader）——
    // pLoader（广告过滤清单加载器）原样保留在链上，不复制广告过滤算法。
    // 三处覆盖：loader（默认）/ fLoader（分片）/ pLoader（清单），媒体清单与分片全走桥。
    // 幂等由 media-bridge 侧守卫（已是代理 URL 原样返回），此处再挡一层。
    const mediaStream = getAppPlatform().mediaStreamUrl
    const rewrite = (u: unknown) => {
      try {
        const s = String(u)
        if (!mediaStream || s.includes('zplayerstream.localhost')) return s
        const r = mediaStream(s)
        return r && r !== s ? r : s
      } catch {
        return String(u)
      }
    }
    let bridgedFragment: unknown
    if (mediaStream) {
      const Base = (Hls as unknown as { DefaultConfig: { loader: any } }).DefaultConfig.loader
      bridgedFragment = class extends Base {
        load(context: { url?: string }, config: unknown, callbacks: unknown) {
          context.url = rewrite(context.url)
          return super.load(context, config, callbacks)
        }
      }
    }
    const bridgedPlaylist = mediaStream && opts.adStripLoader
      ? class extends (opts.adStripLoader as any) {
          load(context: { url?: string }, config: unknown, callbacks: unknown) {
            context.url = rewrite(context.url)
            return super.load(context, config, callbacks)
          }
        }
      : opts.adStripLoader
    // hls config 的 loader 三键（pLoader/loader/fLoader）只在有实例时出现——显式
    // `undefined` 键会被 hls.js mergeConfig（Babel objectSpread2 逐键 defineProperty）
    // 覆盖掉默认 loader（config.loader = undefined → 首分片 `new undefined()` 崩，
    // Electron/TV 主播放链全挂）。pLoader 有 `|| Loader` 兜底但同样不显式带 undefined 键。
    // 四种组合：Electron（adStrip、无桥）→ {pLoader}；Tauri（adStrip+桥）→ 三键齐；
    // 桥无 adStrip → {loader,fLoader}；纯浏览器全无 → {}。
    const instance = new Hls({
      ...(bridgedPlaylist ? { pLoader: bridgedPlaylist as PlaylistLoaderConstructor } : {}),
      ...(mediaStream ? { loader: bridgedFragment as never, fLoader: bridgedFragment as never } : {}),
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
    if (opts.onHealthy) {
      // 计数清零信号（决策器 markHealthy）：网络或本地缓存命中都会发 FRAG_LOADED
      instance.on(Hls.Events.FRAG_LOADED, () => { opts.onHealthy!('frag-loaded') })
      // 分片真正进 MSE buffer（视频轨可渲染）——「黑屏有声」假死判愈的唯一信号
      instance.on(Hls.Events.FRAG_BUFFERED, () => { opts.onHealthy!('frag-buffered') })
    }
    instance.on(Hls.Events.ERROR, (_e, data) => {
      // 过期会话守卫:destroy 途中/实例已被替换的 in-flight 错误丢弃,
      // 避免打到新 session 上触发多余的自动换线
      if (!data.fatal || destroyed || hlsInstance !== instance) return
      if (opts.onHlsError) {
        // 批次 D:结构化上报 + 恢复动作封装（hls 实例不外泄，动作内部沿用同一过期会话守卫）
        const type = String(data.type || '')
        const details = String(data.details || '')
        // hls.js data.response 只在 networkError 类错误携带（v1.x，response.code 为 HTTP 状态）
        const httpStatus = data.response?.code
        const actions: HlsRecoveryActions = {
          startLoad(delayMs) {
            if (destroyed || hlsInstance !== instance) return
            if (delayMs > 0) {
              setTimeout(() => {
                if (!destroyed && hlsInstance === instance) {
                  try { instance.startLoad() } catch { /* 实例已不可用,过期会话自然丢弃 */ }
                }
              }, delayMs)
            }
            else {
              try { instance.startLoad() } catch { /* noop */ }
            }
          },
          recoverMedia(swapAudio) {
            if (destroyed || hlsInstance !== instance) return
            try {
              if (swapAudio) instance.swapAudioCodec()
              instance.recoverMediaError()
            }
            catch { /* 恢复动作失败:错误会再次上报,由决策器走下一档 */ }
          },
        }
        opts.onHlsError({ type, details, message: describeHlsError(type, details, httpStatus), httpStatus }, actions)
        return
      }
      opts.onFatalError?.('播放出错')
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
    hotkey: opts.hotkey ?? true,
    video: {
      url: playbackUrl,
      type: isHls ? 'customHls' : 'normal',
    },
  }

  const finalOptions = opts.extendOptions
    ? await opts.extendOptions(baseOptions, { isHls })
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
    // 先无条件落盘/复位（端独有）,再走自动连播判断:
    // 不切下一集时这是本集进度最后一次保存机会
    opts.onEnded?.({
      player, video, isHls, isDirect, seek, session: opts.sessionToken, url: playbackUrl,
    })
    if (opts.onEndedAutoPlayNext) {
      // 端自己决定是否切下一集 + 调 switchEpisode + resolveAndPlay
      opts.onEndedAutoPlayNext({
        player, video, isHls, isDirect, seek, session: opts.sessionToken, url: playbackUrl,
      })
    }
  }

  video.onerror = () => {
    // 批次 D 契约：注入 onHlsError 后，hls 会话的致命错误由 hls.js ERROR(fatal) →
    // 恢复链独占处理。video.onerror 是同一错误（MEDIA_ERR_DECODE 等）的元素级重复
    // 通知——直通 onFatalError 会在恢复进行中盖错误遮罩（desktop error.value 无人清）
    // 或销毁 loader 掐死刚做出的 recoverMedia 决策（TV），故静默丢弃。
    // 非 hls（直链/原生）与未注入 onHlsError 的调用方保持原直通行为。
    if (isHls && opts.onHlsError) {
      console.debug('[loader] video.onerror dropped in hls session (hls fatal path owns it)')
      return
    }
    opts.onFatalError?.('播放出错')
  }

  // tv 用:video 缓冲/播放事件维持 playing/buffering 状态
  if (opts.onPlay) video.onplay = opts.onPlay
  if (opts.onPause) video.onpause = opts.onPause
  if (opts.onWaiting) video.onwaiting = opts.onWaiting
  if (opts.onPlaying) video.onplaying = opts.onPlaying
  if (opts.onCanPlay) video.oncanplay = opts.onCanPlay

  function destroy() {
    destroyed = true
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
