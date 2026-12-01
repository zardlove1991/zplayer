/**
 * AppPlatformConfig —— 应用层平台差异注入点（与 shared/core 的 setPlatformHttp 同模式）。
 *
 * 共享视图（app-core/views/*）不感知端差异，通过本配置获得：
 * - imageUrl：图片 URL 的端内解析。desktop 注入 proxyResourceUrl（原样返回，
 *   Electron 直连 + 受限域 IPC data-url 由各组件按需处理）；tv 注入 resolveImageSrc
 *   （受限域走 CapacitorHttp 拉 data-url + 内存缓存）。
 * - syncAfterMutation：收藏/历史等增删改后的 WebDAV 同步钩子。desktop 注入
 *   scheduleDataSync；tv 无 WebDAV 传 undefined（调用侧用 ?. 安全跳过）。
 *
 * 必须在 main.js 模块顶层（setPlatformHttp 旁边）调用 setAppPlatform。
 * 仅注入与共享视图相关的差异；Electron/Capacitor 专属能力不要塞进这里。
 */

import type { Component } from 'vue'

export interface ChannelSpeedResult {
  ok: boolean
  latency?: number
  ipVersion?: string
  error?: string
}

/** 跳播放器的入参：base 为端无关 query（id/name/pic/index），线路数据由端决定怎么传
 * （desktop Player 吃 urls+flag，TV Player 吃全线路 routes） */
export interface GoPlayerInput {
  base: Record<string, string>
  playFlags: string[]
  playUrls: string[][]
  activeFlagIndex: number
}

export interface DetailCacheParts {
  /** 单集缓存角标按钮（desktop 专属能力,TV 无本地下载） */
  EpisodeCacheButton: unknown
  /** 「缓存全部」按钮 */
  CacheAllButton: unknown
}

/** 卡片 3D 鼠标跟随倾斜（desktop 专属交互,TV 无鼠标；不注入则无倾斜）。
 * `style` 直接是 ComputedRef<CSSProperties>,消费方模板会自动解包,
 * 不要再包一层 computed 取 .value。 */
export interface CardTiltInstance {
  style: import('vue').ComputedRef<import('vue').CSSProperties>
  bind(el: HTMLElement): void
  unbind?(): void
}

export type CardTiltFactory = (options: { maxAngle: number, scale: number, perspective: number }) => CardTiltInstance

/** 直播源 URL 转换（TV dev 走 /__proxy/，desktop 原样返回）。
 * 抽离 LivePlayer 时同步注入,避免共享视图层感知端内传输层 */
export type LiveProxyUrl = (url: string) => string

/** 直播播放器端差异注入（proxyUrl：URL 转换；nativeControls：video 原生控制条开关，
 * desktop 注入 true 补回暂停/音量/全屏 UI，TV 缺省 false 用 #player-actions + 焦点导航；
 * 后续若 desktop 要写回 playerStore 等副作用,在此扩展。观影室集成走事件总线,
 * 见 subscribeLiveRemote / emitLiveRemote / LIVE_REMOTE_DISABLE_EVENT）。
 */
export interface LivePlayerHooks {
  proxyUrl?: LiveProxyUrl
  /** video 原生控制条。缺省 → 无 controls（TV 场景：自定义操作栏 + 遥控器焦点） */
  nativeControls?: boolean
}

/** 能力开关（极简构建注入 false 关闭入口；全量构建不注入 → 全部 true）。 */
export interface PlatformFeatures {
  cache?: boolean
  torrent?: boolean
  cast?: boolean
  identify?: boolean
  localTvbox?: boolean
  aggregatePlugin?: boolean
  discover?: boolean
}

const DEFAULT_PLATFORM_FEATURES: Required<PlatformFeatures> = {
  cache: true,
  torrent: true,
  cast: true,
  identify: true,
  localTvbox: true,
  aggregatePlugin: true,
  discover: true,
}

/** 读取能力开关（缺省全部 true）。每次调用返回新对象，避免外部改写缺省值。 */
export function getAppPlatformFeatures(): Required<PlatformFeatures> {
  return { ...DEFAULT_PLATFORM_FEATURES, ...config.features }
}

/** 首页变体注入（desktop 走 redesign + 专属 Hero；TV/mobile 不注入 → classic）。 */
export interface HomePlatformHooks {
  variant: 'redesign'
  hero?: Component
  /** 首页分类导航组件（desktop 注入液态导航 GooeyNav 变体；TV/mobile 缺省 undefined →
   *  共享 TabBar 照旧）。契约同 TabBar：{key,label}[] + v-model（key 字符串）。 */
  categoryNav?: Component
}

/** 海报快照桥（desktop 注入；TV/mobile 缺省 undefined → 收藏/历史页海报自愈链退化为纯网络 heal）。
 *  收藏/历史存的是收藏时刻的 pic 快照，图床换域/清文件后必然碎图；自愈链（shared poster-heal）
 *  负责重拉详情换新 URL，本桥负责把新鲜海报字节落本地（zplayer-cache/posters/），之后展示与
 *  图床死活解耦。 */
export interface AppPosterBridge {
  /** 快照命中 → 返回缓存协议 URL（zplayer-cache://… / http://zplayercache.localhost/…），未命中 undefined */
  resolveSnapshot(siteId: string, vodId: string): Promise<string | undefined>
  /** 把海报 URL 字节下载为本地快照（桥内含去重/负缓存/已存跳过，可重复调用） */
  save(siteId: string, vodId: string, url: string): Promise<void>
  /** 移除收藏/历史条目时清理对应快照目录 */
  forget(siteId: string, vodId: string): void
}

export interface AppPlatformConfig {
  imageUrl(url: string | undefined | null): string
  syncAfterMutation?(): void
  /** 海报快照桥（desktop 注入；TV/mobile 缺省 undefined，消费方 ?. 安全跳过） */
  poster?: AppPosterBridge
  /** 频道测速（desktop 走 Electron IPC）。缺省 → 共享 Live 页不渲染测速入口 */
  liveSpeedTest?(url: string): Promise<ChannelSpeedResult>
  /** 源健康详情弹层（desktop 用 NPopover；TV 因焦点穿透风险关闭，仅色点 + title） */
  liveHealthPopover?: boolean
  /** 频道列表分组内分页大小（TV 焦点性能：1000+ 频道全量挂焦点候选会逐键卡顿）。
   * 缺省 → 全量渲染不出现「加载更多」 */
  channelPageSize?: number
  /** 详情页跳播放器。缺省 → 共享 Detail 按 TV 契约 push 全线路 routes */
  goPlayer?(input: GoPlayerInput): void
  /** 详情页视频缓存 UI（desktop 注入组件对；TV 缺省不渲染缓存入口） */
  videoCache?: DetailCacheParts
  /** 卡片 3D 鼠标跟随倾斜（desktop 注入 useCardTilt 工厂；TV 缺省无倾斜） */
  cardTilt?: CardTiltFactory
  /** 列表卡片悬浮分享入口（desktop 注入全局海报分享桥 openVideoCardShare；
   * TV 无分享桥缺省不注入 → VideoCard 不渲染分享按钮）。opts.siteId：收藏/历史条目
   * 属于各自来源站，传入后用该站 adapter 解析（缺省 = 当前站） */
  cardShare?: (film: import('@zplayer/shared/video').CmsVideo, opts?: { siteId?: string }) => void
  /** 直播播放器端差异注入（desktop 全注入；TV 仅 proxyUrl 走 /__proxy/）。
   * 缺省 → 共享 LivePlayer 退化为基本功能:无 URL 代理、无速率同步、无远程切台 */
  livePlayer?: LivePlayerHooks
  /** 首页「未配置源」空态的引导按钮（label + 跳转目标，经 zplayer-nav 派发）。
   * 缺省 → desktop 语义「前往源管理」；TV 注入配对引导（TV 无本机源管理） */
  sourceEmptyAction?: { label: string, target: string }
  /** 详情页豆瓣短评滚动到底自动加载下一页（desktop 有鼠标滚轮；TV 缺省保留「加载更多」按钮走焦点导航） */
  detailCommentsInfiniteScroll?: boolean
  /** 详情页选集「已看」角标（desktop 注入；TV 缺省不显示，纯展示无焦点交互） */
  watchedEpisodeBadge?: boolean
  /** desktop 系壳有设置页（设置导航/深链入口用）。TV/mobile 不注入时隐藏桌面设置深链。 */
  settingsNavigation?: boolean
  /** 顶栏承载页面导航（返回+面包屑）：desktop 注入 true 后，页面内容不再渲染页内导航条，
   *  导航上收到桌面顶栏（设计稿 Video Detail Topbar 形态）。TV/mobile 缺省 undefined → 页内导航条照旧。 */
  topBarNavigation?: boolean
  /** 媒体资源桥（P3，Tauri 等 forceNetworkBridge 壳）：hls.js/flv.js 的清单与分片
   *  请求改写到壳内流式代取协议（Range + 策略 Referer/UA）。Electron/TV 不注入
   *  （渲染层直连即可）。 */
  mediaStreamUrl?: (url: string) => string
  /** 首页变体；缺省保持 TV/classic，desktop 注入 redesign 与专属 Hero。 */
  home?: HomePlatformHooks
  /** 能力开关；缺省全部 true，极简构建注入 false 关闭对应入口。 */
  features?: PlatformFeatures
}

/** 共享 LivePlayer 暴露给端外层桥接的 live remote 钩子（事件总线模式）：
 * - 共享 LivePlayer 在 setup 调 subscribeLiveRemote(handler),卸载时取消
 *   handler 接收入参 = LiveState（房主广播），内部触发 loadStream
 * - 端外层（如 desktop useLiveSync）调 emitLiveRemote(state) 推送
 * - syncDisableControls 走 window CustomEvent 'zplayer-live:disable-changed',
 *   共享 LivePlayer 监听并更新本地 ref（与 ToastHost 的 'uni-toast' 模式一致）
 *
 * TV 不调用任何函数,共享 LivePlayer 自然只读本地状态。
 */
type LiveRemoteHandler = (state: import('@zplayer/shared/watch-room').LiveState) => void

const liveRemoteHandlers: Set<LiveRemoteHandler> = new Set()

export function subscribeLiveRemote(handler: LiveRemoteHandler): () => void {
  liveRemoteHandlers.add(handler)
  return () => liveRemoteHandlers.delete(handler)
}

export function emitLiveRemote(state: import('@zplayer/shared/watch-room').LiveState): void {
  liveRemoteHandlers.forEach(h => h(state))
}

/** 全局 disable-changed 事件,detail 为 boolean */
export const LIVE_REMOTE_DISABLE_EVENT = 'zplayer-live:disable-changed'
export function emitLiveRemoteDisable(value: boolean): void {
  window.dispatchEvent(new CustomEvent(LIVE_REMOTE_DISABLE_EVENT, { detail: value }))
}

const config: AppPlatformConfig = {
  // 缺省实现：原样返回。未注入时共享视图仍可用（图片直连），行为可预期。
  imageUrl: url => url || '',
}

export function setAppPlatform(patch: Partial<AppPlatformConfig>) {
  Object.assign(config, patch)
}

export function getAppPlatform(): AppPlatformConfig {
  return config
}
