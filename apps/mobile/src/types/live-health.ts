export type LiveHealthStatus = 'unknown' | 'healthy' | 'degraded' | 'unhealthy'

export type LiveCapabilityStatus = 'ok' | 'fail'

/**
 * 直播源健康检测结果（对齐视频模块 SiteHealth 语义，见
 * apps/mobile/src/types/site-health.ts）。
 *
 * 能力分项：
 * - list：直播源列表可拉取且解析出频道（对应视频的 getCategories/getVideoList）
 * - stream：抽测第一个频道的流地址 master m3u8 可达（直播真正能播的判据）
 * 全 ok=healthy / 全 fail=unhealthy / 部分=degraded
 */
export interface LiveHealth {
  sourceId: string
  status: LiveHealthStatus
  latencyMs?: number
  /** 列表解析出的频道数 */
  channelCount?: number
  error?: string
  checkedAt: number
  capabilities?: {
    list?: LiveCapabilityStatus
    stream?: LiveCapabilityStatus
  }
}
