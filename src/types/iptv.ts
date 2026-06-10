export interface IptvSource {
  id: string
  name: string
  url: string
  type: 'remote' | 'manual'
  enabled: boolean
  lastSyncAt?: number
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
}
