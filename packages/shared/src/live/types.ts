// packages/shared/src/live/types.ts
// 直播流（IPTV）共享类型：mobile / desktop / zplayer-plugin 三方共用，避免各端重复定义漂移。

export interface IptvSource {
  id: string
  name: string
  url: string
  type: 'remote' | 'manual'
  enabled: boolean
  lastSyncAt?: number
  /** m3u 头部 #EXTM3U x-tvg-url 解析出的 EPG 节目单地址 */
 epgUrl?: string
}

export interface ChannelRoute {
  url: string
  logo?: string
}

export interface Channel {
  id: string
  name: string
  group: string
  routes: ChannelRoute[]
  iptvSourceId: string
  /** 频道级台标，m3u tvg-logo 解析得到，优先级高于 routes[0].logo */
  logo?: string
  /** m3u tvg-id，可用于关联 XMLTV 频道 */
  tvgId?: string
  /**
   * 时移（catchup）模板字符串，格式 "mode-source"，如：
   *   "append-?playbackbegin=${(b)yyyyMMddHHmmss}&playbackend=${(e)yyyyMMddHHmmss}"
   *   "default-?playseek=${(b)yyyyMMddHHmmss}-${(e)yyyyMMddHHmmss}"
   *
   * 解析自 m3u 头部 #EXTINF 行的 catchup / catchup-source 属性，
   * 或 #EXTM3U 全局默认。回放时由 renderCatchupUrl（catchup.ts）渲染成回放 URL，
   * 仅对声明了模板的源生效；无模板的源维持"暂不支持时移"
   * （详见 AGENTS.md「节目单 tap-jump 跳到过去节目不生效」）。
   */
  playback?: string
}

/** EPG 节目单条目，对应 XMLTV <programme> */
export interface EpgProgram {
  /** XMLTV channel id，与 Channel.tvgId 对齐 */
  channelId: string
  /** 开始时间，unix ms (UTC) */
  start: number
  /** 结束时间，unix ms (UTC) */
  end: number
  /** 节目名 */
  title: string
}

/**
 * 判断直播源是否同步过期。
 *
 * migu_video 等上游 CDN 的 URL 签名是时间绑定的（timestamp / SecurityKey /
 * client_ip），同步后几分钟到十几分钟就过期。超过阈值时 UI 应提示用户重新 sync，
 * 避免"今天签的 URL 下午就 403"这类问题。
 *
 * @param source - 直播源
 * @param thresholdMs - 过期阈值，默认 30 分钟
 */
export function isSyncStale(source: Pick<IptvSource, 'lastSyncAt'>, thresholdMs = 30 * 60 * 1000): boolean {
  if (!source.lastSyncAt) return true
  return Date.now() - source.lastSyncAt > thresholdMs
}

export type LiveHealthStatus = 'unknown' | 'healthy' | 'degraded' | 'unhealthy'

export type LiveCapabilityStatus = 'ok' | 'fail'

/**
 * 直播源健康检测结果（对齐视频模块 SiteHealth 语义）。
 *
 * 能力分项：
 * - list：直播源列表可拉取且解析出频道
 * - stream：抽测第一个频道的流地址 master m3u8 可达
 * 全 ok=healthy / 全 fail=unhealthy / 部分=degraded
 */
export interface LiveHealth {
  sourceId: string
  status: LiveHealthStatus
  latencyMs?: number
  channelCount?: number
  error?: string
  checkedAt: number
  capabilities?: {
    list?: LiveCapabilityStatus
    stream?: LiveCapabilityStatus
  }
}
