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
