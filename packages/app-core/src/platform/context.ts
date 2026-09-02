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
