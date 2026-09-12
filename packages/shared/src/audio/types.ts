/**
 * 音频模块类型 —— 跨 desktop / future mobile 共用。
 *
 * 命名上避开 Audio（浏览器 Web Audio API 同名），用 AudioShow / AudioEpisode /
 * AudioSourceKind / AudioAdapter 等显式词汇。所有音频属性在 shared 包内统一建模，
 * 避免与 music 模块的 MusicSong 字段耦合。
 */

/** 适配器来源类型。rss = 手动 RSS；itunes = Apple Podcasts 发现层（不持久化订阅）；lrts = 懒人听书 API（封闭）；netease = 网易云电台（weapi 公开接口，免登录）；ximalaya = 喜马拉雅（web 端接口，免登录免费内容）。 */
export type AudioSourceKind = 'rss' | 'itunes' | 'lrts' | 'netease' | 'ximalaya'

/**
  内置硬编码 audio adapter key 白名单（aggregate-plugin audioBuiltins 校验）。
  plugin 推非法 key（如 'unknown-source'）会被过滤掉，不启用。
  当前内置：lrts（懒人听书）、netease（网易云电台）、ximalaya（喜马拉雅）。RSS / iTunes 不算内置（用户手动加 / Apple 发现层）。
*/
export const BUILTIN_AUDIO_SOURCES = ['lrts', 'netease', 'ximalaya'] as const

export type BuiltinAudioSourceKey = typeof BUILTIN_AUDIO_SOURCES[number]

/**
  节目（podcast show / audiobook series）。跨 sourceKind 全局唯一 id。
  id 格式：`kind:sourceId`，如 `rss:https://example.com/feed.xml` / `lrts:73463570` / `itunes:123456`。
  store 去重键 = id（不是 feedUrl）。
*/
export interface AudioShow {
  /** 唯一 id：`kind:sourceId` 字符串。 */
  id: string
  sourceKind: AudioSourceKind
  /** RSS / iTunes 节目有；LRTS / netease 没有（走 adapter 内部路由拿单集），此字段为空字符串。 */
  feedUrl?: string
  title: string
  author: string
  cover: string
  description?: string
  category?: string
  language?: string
  /**
   * Podcast Namespace <podcast:medium> 字段：
   * 'podcast' | 'audiobook' | 'music' | 'video' | 'film' | 'newsletter' | 'blog' | 'publisher' | 'course' | 其他。
   * 没解析到时回退 'podcast'。LRTS 节目按 `fatherTypeName` 推断（'有声小说' → 'audiobook'，其他 → 'podcast'）。
   */
  medium?: string
  /** 最近一次成功拉取 feed 的 epoch ms（用于刷新提示）。 */
  lastFetchedAt: number
}

/** 单集。 */
export interface AudioEpisode {
  /** RSS guid / LRTS 单集 id / netease 歌曲 id（mainSong.id，fetchPlayUrl 靠它二次取直链）。 */
  id: string
  /** 引用 AudioShow.id（`kind:sourceId` 字符串）。 */
  showId: string
  title: string
  description?: string
  /**
   * <enclosure url> / LRTS 单集直链 URL。可被 `<audio>` 元素直接播放；
   * 若 adapter 走二次接口（fetchPlayUrl），此处可能为空字符串或占位 URL，player.playEpisode 内部再调。
   */
  audioUrl: string
  /** <enclosure type> 或推断值，常见 audio/mpeg / audio/mp4。LRTS 默认 'audio/mpeg'。 */
  mimeType: string
  /** <enclosure length> 字节数；LRTS 用 menuList[].size（字符串转数字）。可选。 */
  size?: number
  /** 解析后的时长（秒）。 */
  durationSec?: number
  /** RSS pubDate / LRTS lastModify。epoch ms。 */
  pubDate?: number
  /** 单集封面（<itunes:image> 在 item 级别）。LRTS 单集通常无独立封面，回退 show.cover。 */
  artwork?: string
  /** <podcast:chapters url>，P0 只解析字段不消费。LRTS 单集通常无。 */
  chaptersUrl?: string
  /**
   * LRTS menuList[].section（章节序号，从 1 开始）。
   * 调 getListenPath 接口时拼进 sections=[<section>] 和 section=<section>。
   * 其他 adapter 不填。
   */
  section?: number
  /**
   * LRTS 实体类型（getListenPath 的 entityType 参数）。
   * 实测有声书 = 3、专辑 = 1。LRTS adapter 从 menuList 上下文推断，其他 adapter 不填。
   */
  entityType?: number
  /**
   * LRTS menuList[].cantListen —— 单集播放门禁（API 原始字段）。
   * 实测该字段恒为 0（API 层不锁），VIP 锁定改用 isVip 字段判断。保留本字段作 API 保真。
   */
  cantListen?: 0 | 1
  /**
   * LRTS menuList[].payType 派生 —— 单集 VIP 锁定标识。
   * true = VIP/付费锁定（payType === 2 且未购买），UI 层据此置灰 + 显示锁标 + VIP 徽章，播放前拦截 toast。
   * 派生规则：payType === 2 && buy !== 1（已购买的付费集不锁定，可正常播放）。
   * 实测 section 1~4 的 payType=0（免费），section 5 起 payType=2（VIP）—— 与「从第 5 集开始是 VIP」一致。
   * 其他 adapter 不填。
   */
  isVip?: boolean
}

/**
  订阅按节目 id 拉取 episodes（IAudioAdapter.fetchShow / fetchEpisodes）。
  注：参数名仍叫 `feedUrl` 是历史兼容（早期 adapter 都是 RSS）。LRTS adapter 内部把 id 切出 bookId 路由。
*/
/** 单集分页结果。 */
export interface AudioEpisodePage {
  episodes: AudioEpisode[]
  total: number
  hasMore: boolean
}

export interface IAudioAdapter {
  readonly sourceKind: AudioSourceKind
  fetchShow(feedUrl: string): Promise<AudioShow>
  /** 拉单集列表。pageNum 从 1 开始；pageSize 默认 50。返回分页结果。 */
  fetchEpisodes(feedUrl: string, pageNum?: number, pageSize?: number): Promise<AudioEpisodePage>
}

/**
  LRTS 专用能力接口（LRTS adapter implements；其他 adapter 不实现）。
  通过 duck-typing 检查 adapter 是否实现了 ILrtsAdapter。
*/
export interface ILrtsAdapter {
  /** LRTS 首页推荐（轮播 + 限免 + 子分类推荐）。 */
  fetchHomeFeed(): Promise<LrtsHomeFeed>
  /** LRTS 分类列表（tabList），不含 subList。 */
  fetchCategories(): Promise<LrtsCategory[]>
  /** LRTS 排行榜详情。 */
  fetchRankList(rankId: number, rangeType?: number): Promise<LrtsBook[]>
  /** 分类下的书籍列表（分页）。categoryId 来自 fetchCategories 的 id。 */
  fetchCategoryBooks(categoryId: number, pageNum?: number, pageSize?: number): Promise<{
    books: LrtsBook[]
    total: number
    hasMore: boolean
  }>
  /** LRTS 搜索（客户端 AJAX endpoint `/ajax/search`）。 */
  searchBooks(keyword: string, pageSize?: number): Promise<LrtsBook[]>
  /** LRTS 单集播放 URL（`/ajax/getListenPath` 签名直链）。 */
  fetchPlayUrl(episode: AudioEpisode): Promise<string>
}

/**
  喜马拉雅专用能力接口（XimalayaAdapter implements；其他 adapter 不实现）。
  通过 duck-typing 检查 adapter 是否实现了 IXimalayaAdapter。
  播放走专辑 RSS 直链（仅「开通播客分发」的专辑有 RSS）；列表全量免签匿名。
  2026-09 调研终判：baseInfo 播放接口对自动化环境综合风控，免登录路线不碰。
*/
export interface IXimalayaAdapter {
  /** 单集播放 URL（专辑 RSS enclosure 直链，无签名无时效）。 */
  fetchPlayUrl(episode: AudioEpisode): Promise<string>
}

/**
  网易云电台专用能力接口（NeteaseRadioAdapter implements；其他 adapter 不实现）。
  通过 duck-typing 检查 adapter 是否实现了 INeteaseRadioAdapter。
  端点全部免登录（weapi 匿名可调，2026-09 实测）；付费/VIP 节目走 isVip 门禁，不做登录解锁。
*/
export interface INeteaseRadioAdapter {
  /** 网易云电台总榜（weapi/djradio/toplist）。 */
  fetchToplist(): Promise<NeteaseRadio[]>
  /** 电台分类列表（weapi/djradio/category/get，运营数据动态拉取，不硬编码）。 */
  fetchCategories(): Promise<NeteaseRadioCategory[]>
  /** 分类下的电台列表（分页，weapi/djradio/hot）。cateId 来自 fetchCategories 的 id（如 10001=有声书）。 */
  fetchCategoryRadios(cateId: number, pageNum?: number, pageSize?: number): Promise<{
    radios: NeteaseRadio[]
    total: number
    hasMore: boolean
  }>
  /** 电台搜索（weapi/search/get type=1009）。 */
  searchRadios(keyword: string, pageSize?: number): Promise<NeteaseRadio[]>
  /** 单集播放 URL（weapi/song/enhance/player/url 时效签名直链，播放时现取不持久化）。 */
  fetchPlayUrl(episode: AudioEpisode): Promise<string>
}

/** 网易云电台分类。 */
export interface NeteaseRadioCategory {
  id: number
  name: string
}

/** 网易云电台（来自榜单/分类列表/搜索，字段为 weapi 响应的归一化子集）。 */
export interface NeteaseRadio {
  id: number
  name: string
  /** 主播昵称（dj.nickname）。 */
  author: string
  cover: string
  desc?: string
  category?: string
  categoryId?: number
  /** 节目（单集）数。 */
  programCount?: number
  /** 订阅数。 */
  subCount?: number
  playCount?: number
}

/** Apple Podcasts 发现（只用来搜索节目）。不会产生订阅，订阅还是要走 RSS adapter。 */
export interface ITunesDiscovery {
  searchPodcasts(keyword: string, country?: string): Promise<AudioShow[]>
  /** 通过 collectionId 拿到 feedUrl + 元数据，再走 RSS adapter 订阅。 */
  lookupByCollectionId(collectionId: string, country?: string): Promise<AudioShow>
}

/** LRTS 首页推荐。 */
export interface LrtsHomeFeed {
  banners: LrtsBanner[]
  featuredBooks: LrtsBook[]
  /** 按 subTypeId 分组的推荐书列表（每组是一类）。 */
  sections: LrtsSection[]
}

/** LRTS 轮播。 */
export interface LrtsBanner {
  /** 点击跳转目标 bookId。 */
  bookId: number
  title: string
  image: string
  link?: string
}

/** LRTS 分类。 */
export interface LrtsCategory {
  id: number
  name: string
  type?: number
  /** 二级分类（可选）。 */
  subList?: LrtsCategory[]
}

/** LRTS 单本书（来自 rankList.bookList / /boutique/list.list，schema 不同字段各取所需）。 */
export interface LrtsBook {
  id: number
  name: string
  author: string
  announcer?: string
  cover: string
  bestCover?: string
  desc?: string
  /** 总时长（秒）。 */
  length?: number
  /** 单集数。 */
  sections?: number
  feeType?: number
  cantListen?: 0 | 1
  cantDown?: 0 | 1
  appOnly?: 0 | 1
  typeId?: number
  typeName?: string
  fatherTypeId?: number
  fatherTypeName?: string
  /** 分类标签。 */
  tags?: string[]
  /** 1=连载 / 2=已完结。 */
  state?: number
  plays?: number
  download?: number
  score?: number
  commentCount?: number
  lastUpdateTime?: string
  /** 短推荐语（getResourceList 返回）。 */
  shortRecReason?: string
  /** 热度值（getResourceList 返回的 hot 字段）。 */
  hot?: number
  /**
   * 运营给的推荐理由（仅 /boutique/list 数据带，bookDetail 不带）。
   * UI 可用作卡片副标题。
   */
  recReason?: string
}

/** LRTS 首页分组（一个分类 + 该分类下的若干书）。 */
export interface LrtsSection {
  categoryId: number
  title: string
  books: LrtsBook[]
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

/**
  id 工具函数 —— 把 (kind, sourceId) 拼成全局唯一 id。
  使用场景：subscribeShow 时构造；migrateStore 时拆分。
*/
export function makeAudioId(kind: AudioSourceKind, sourceId: string | number): string {
  return `${kind}:${String(sourceId)}`
}

/** 把 `kind:sourceId` 拆成 (kind, sourceId)。
 * kind 必须是 'rss' | 'itunes' | 'lrts' | 'netease' | 'ximalaya' 之一，否则返回 null（避免 `https://...` 的 `:` 被误切）。
 */
export function parseAudioId(id: string): { kind: AudioSourceKind, sourceId: string } | null {
  if (typeof id !== 'string') return null
  const idx = id.indexOf(':')
  if (idx <= 0 || idx === id.length - 1) return null
  const kind = id.slice(0, idx) as AudioSourceKind
  if (kind !== 'rss' && kind !== 'itunes' && kind !== 'lrts' && kind !== 'netease' && kind !== 'ximalaya') return null
  return { kind, sourceId: id.slice(idx + 1) }
}
