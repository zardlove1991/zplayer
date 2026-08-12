// packages/shared/src/live/types.ts
// 直播流（IPTV）共享类型：mobile / desktop / aggregate-plugin 三方共用，避免各端重复定义漂移。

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