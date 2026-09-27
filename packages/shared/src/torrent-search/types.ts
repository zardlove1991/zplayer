// packages/shared/src/torrent-search/types.ts
// 磁力搜索类型定义。服务为用户自备的磁力索引（bitmagnet / Prowlarr / Jackett 走 Torznab，
// torrents-csv 走自带 JSON API），公开仓库不内置任何源地址 / 实例 / 索引数据。

/** 源协议类型（pansou/apibay = 内置聚合默认源，开箱即用；其余为自建协议） */
export type TorrentSearchSourceKind = 'pansou' | 'apibay' | 'torznab' | 'torrents-csv'

/** 设置页类型下拉的展示文案（pansou/apibay 不出现在自建源表单下拉，仅供内置源 chip 展示） */
export const TORRENT_SOURCE_KIND_LABELS: Record<TorrentSearchSourceKind, string> = {
  pansou: '内置聚合（pansou）',
  apibay: 'TPB 索引（apibay）',
  torznab: 'Torznab（bitmagnet / Prowlarr / Jackett）',
  'torrents-csv': 'torrents-csv（轻量索引）',
}

/** 内置聚合默认源（固定 id；pansou 服务复用网盘搜索页配置，desktop 自动拉起） */
export const BUILTIN_PANSOU_SOURCE = {
  id: 'builtin-pansou',
  name: '内置聚合',
  kind: 'pansou',
} as const

/**
 * 内置 TPB 索引源（ThePirateBay 官方 API apibay.org，2026-09-27 实测直连可用）：
 * seeders/size/infohash 齐全，数据质量比 TG 聚合磁力高一个量级；英文关键词覆盖强、中文弱。
 * 服务地址写死官方域名（镜像很多但轮换快，官方 API 多年稳定）。
 */
export const APIBAY_DEFAULT_BASE_URL = 'https://apibay.org'
export const BUILTIN_APIBAY_SOURCE = {
  id: 'builtin-apibay',
  name: 'TPB 索引',
  kind: 'apibay',
} as const

/** 一个搜索源 = 一份服务配置（设置页 CRUD，store 持久化，仅存本机不进云同步） */
export interface TorrentSearchSourceConfig {
  /** crypto.randomUUID() 不可用时的降级 id（store 内生成） */
  id: string
  /** 用户可读名，如「我的 bitmagnet」 */
  name: string
  kind: TorrentSearchSourceKind
  /** 原始输入（容忍粘贴完整带 query 的 Torznab URL，请求前规范化） */
  baseURL: string
  /** torznab 必填（Prowlarr/Jackett UI 里的 api key）；torrents-csv 无 */
  apiKey?: string
  enabled: boolean
}

/** 归一化后的一条搜索结果（UI 唯一消费形态） */
export interface TorrentSearchResult {
  /** 去重/列表键：小写 hex infohash；无 infohash 时退化为 `${sourceId}|${magnetURI || pageUrl || title}` */
  key: string
  name: string
  sourceId: string
  /** 源展示名（卡片徽标；多源命中同一种子时合并为「A + B」） */
  sourceName: string
  /** 优先级：torznab:attr magneturl > enclosure url（magnet: 前缀）> link（magnet: 前缀）> 由 infohash 拼 */
  magnetURI?: string
  /** 小写 40 位 hex（32 位 base32 自动转 hex） */
  infoHash?: string
  /** bytes；取值顺序 enclosure@length > <size> > attr size */
  size?: number
  seeders?: number
  leechers?: number
  /** pubDate（RFC822）/ created_unix（秒）→ "YYYY-MM-DD HH:mm" */
  publishedAt?: string
  /** IMDB id（apibay imdb 字段 / torznab imdbid attr），TMDB 元数据增强的精确入口 */
  imdbId?: string
  /** 来源消息标题（仅 pansou：磁力 dn 常为英文，消息标题与关键词同语言，辅助相关性排序） */
  contextTitle?: string
  /** torznab cat 数字 → 中文标签（TORRENT_CATEGORY_LABELS），未知原样保留 */
  category?: string
  /** 详情页 URL（<link> 非 magnet 时）；magnet 缺失时卡片降级为「可复制链接」 */
  pageUrl?: string
  /** magnetURI 可直接进下载链路（有 magnetURI 或 infoHash） */
  downloadable: boolean
}

export interface TorrentSearchResponse {
  total: number
  results: TorrentSearchResult[]
}

/** torznab 常用 cat 段 → 中文（未列出的原样保留数字） */
export const TORRENT_CATEGORY_LABELS: Record<string, string> = {
  '2000': '电影',
  '3000': '音乐',
  '4000': '软件',
  '5000': '剧集',
  '6000': '成人',
  '8000': '书籍',
}
