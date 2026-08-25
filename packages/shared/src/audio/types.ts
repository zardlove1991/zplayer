/**
 * 音频模块类型 —— 跨 desktop / future mobile 共用。
 *
 * 命名上避开 Audio（浏览器 Web Audio API 同名），用 AudioShow / AudioEpisode /
 * AudioSourceKind / AudioAdapter 等显式词汇。所有音频属性在 shared 包内统一建模，
 * 避免与 music 模块的 MusicSong 字段耦合。
 */

/** 适配器来源类型。rss = 手动 RSS；itunes = Apple Podcasts 发现层（不持久化订阅）。 */
export type AudioSourceKind = 'rss' | 'itunes'

/** 节目（podcast show / audiobook series）。按 feedUrl 去重。 */
export interface AudioShow {
  /** 唯一 id：rss 源用 feedUrl；itunes 源用 collectionId。 */
  id: string
  sourceKind: AudioSourceKind
  /** RSS feed 拉流地址；itunes 来源也用这个订阅走 RSS adapter 拉单集。 */
  feedUrl: string
  title: string
  author: string
  cover: string
  description?: string
  category?: string
  language?: string
  /**
   * Podcast Namespace <podcast:medium> 字段：
   * 'podcast' | 'audiobook' | 'music' | 'video' | 'film' | 'newsletter' | 'blog' | 'publisher' | 'course' | 其他。
   * 没解析到时回退 'podcast'。
   */
  medium?: string
  /** 最近一次成功拉取 feed 的 epoch ms（用于刷新提示）。 */
  lastFetchedAt: number
}

/** 单集。 */
export interface AudioEpisode {
  /** RSS guid。 */
  id: string
  showId: string
  title: string
  description?: string
  /** <enclosure url="..."> 的直链，desktop Electron 无 CORS/ATS 直连。 */
  audioUrl: string
  /** <enclosure type="...">，常见 audio/mpeg / audio/mp4。 */
  mimeType: string
  /** <enclosure length="..."> 字节数，可选。 */
  size?: number
  /** 解析后的时长（秒）。来源：itunes:duration / podcast namespace value / RSS itunes 命名空间。 */
  durationSec?: number
  /** RFC822 pubDate 转 epoch ms。 */
  pubDate?: number
  /** 单集封面（<itunes:image> 在 item 级别）。 */
  artwork?: string
  /** <podcast:chapters url="...">，P0 只解析字段不消费。 */
  chaptersUrl?: string
}

/** 订阅按节目地址拉取 episodes。 */
export interface IAudioAdapter {
  readonly sourceKind: AudioSourceKind
  fetchShow(feedUrl: string): Promise<AudioShow>
  fetchEpisodes(feedUrl: string): Promise<AudioEpisode[]>
}

/** Apple Podcasts 发现（只用来搜索节目）。不会产生订阅，订阅还是要走 RSS adapter。 */
export interface ITunesDiscovery {
  searchPodcasts(keyword: string, country?: string): Promise<AudioShow[]>
  /** 通过 collectionId 拿到 feedUrl + 元数据，再走 RSS adapter 订阅。 */
  lookupByCollectionId(collectionId: string, country?: string): Promise<AudioShow>
}

/** 历史条目。 */
export interface AudioHistoryEntry {
  showId: string
  episodeId: string
  /** 当前进度（秒）。 */
  position: number
  /** 总时长（秒）。 */
  duration: number
  /** 播放完成时间；undefined = 未完成。 */
  completedAt?: number
  lastPlayedAt: number
  /** 进度 0~1，写盘时冗余，避免频繁除法；0 表示未播或未知。 */
  progress?: number
}

/** 订阅 store 里的节目记录。 */
export interface AudioSubscriptionItem extends AudioShow {
  /** 是否用户主动订阅。 */
  subscribed: boolean
  addedAt: number
}
