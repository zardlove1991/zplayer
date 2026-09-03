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
  /** 单集缓存角标按钮（desktop 专属能力，TV 无本地下载） */
  EpisodeCacheButton: unknown
  /** 「缓存全部」按钮 */
  CacheAllButton: unknown
}

/** 卡片 3D 鼠标跟随倾斜（desktop 专属交互，TV 无鼠标；不注入则无倾斜） */
export interface CardTiltInstance {
  /**
   * 真实类型为 ComputedRef<CSSProperties>（useCardTilt 返回）。
   * 注意：tilt 只是 setup 里的普通对象，Vue **不会**自动解包普通对象内的 ref，
   * 模板里不能写 `:style="tilt.style"`，必须在脚本里显式取 `.value`。
   */
  style: { value: Record<string, string | number> }
  bind(el: HTMLElement): void
}

export type CardTiltFactory = (options: { maxAngle: number, scale: number, perspective: number }) => CardTiltInstance

export interface AppPlatformConfig {
  imageUrl(url: string | undefined | null): string
  syncAfterMutation?(): void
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
