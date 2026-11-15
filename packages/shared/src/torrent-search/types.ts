// packages/shared/src/torrent-search/types.ts
// 磁力搜索类型定义。服务为用户自备的磁力索引（bitmagnet / Prowlarr / Jackett 走 Torznab，
// torrents-csv 走自带 JSON API），公开仓库不内置任何源地址 / 实例 / 索引数据；
// 「网页源（web）」按纸鸢磁力（kiteyuan/magnet-search）规则抓取，规则清单由私有聚合插件分发。

/** 源协议类型（pansou/apibay = 内置聚合默认源，开箱即用；web = 插件下发的规则抓取源；其余为自建协议） */
export type TorrentSearchSourceKind = 'pansou' | 'apibay' | 'web' | 'torznab' | 'torrents-csv'

/** 设置页类型下拉的展示文案（pansou/apibay 不出现在自建源表单下拉，仅供内置源 chip 展示） */
export const TORRENT_SOURCE_KIND_LABELS: Record<TorrentSearchSourceKind, string> = {
  pansou: '内置聚合（pansou）',
  apibay: 'TPB 索引（apibay）',
  web: '网页源（规则抓取）',
  torznab: 'Torznab（bitmagnet / Prowlarr / Jackett）',
  'torrents-csv': 'torrents-csv（轻量索引）',
}

// ─────────────────────────── 网页源规则（纸鸢磁力 schema 子集） ───────────────────────────

/** 单字段提取规则（itemFields 值；html 用 CSS 选择器，json 用点路径） */
export interface TorrentEngineField {
  /** html：CSS 选择器（在列表项内解析）；json：相对列表项的点路径 */
  src: string
  /** text（默认，取文本）/ attr:xxx（取属性）/ value（json 取值） */
  action?: string
  /** 后处理模板：%value% = 原始值、%btih% = 从原始值提取的 infohash（40 位小写 hex） */
  template?: string
}

/** 列表解析配置（首跳与两跳共用结构） */
export interface TorrentEngineParser {
  /** html（默认）：listPointer 是 CSS 选择器；json：listPointer 是点路径 */
  responseType?: 'html' | 'json'
  /** html：列表项选择器；json：结果数组点路径（如 data.list）；缺省 = 整个响应即数组 */
  listPointer?: string
  itemFields: Record<string, TorrentEngineField>
  /** 两跳：对每条列表项抓详情页提取磁力（resolveWebMagnet 懒解析，不进搜索主链） */
  nextStep?: {
    request?: {
      method?: 'GET' | 'POST'
      url?: string
      headers?: Record<string, string>
      /** POST body 形态（与首跳 TorrentEngineRule.payloadType 同语义） */
      payloadType?: 'json' | 'form'
      /** POST body 模板（%SearchKey%/%Page% 占位符；两跳场景 %SearchKey% 空替换） */
      payloadTemplate?: string
    }
    parser?: Pick<TorrentEngineParser, 'responseType' | 'listPointer' | 'itemFields'>
  }
}

/** 纸鸢磁力引擎规则子集（运行时形态；纸鸢原版 stepConfig 由 normalizeTorrentEngineRule 展平导入） */
export interface TorrentEngineRule {
  /** 搜索路径模板（%SearchKey% / %Page% 占位符）；相对 baseURL 拼接，绝对 URL 原样用 */
  searchPath: string
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  /** POST body 形态：json（payloadTemplate 即 JSON 串）/ form（payloadTemplate 按 JSON 解析后转 urlencoded） */
  payloadType?: 'json' | 'form'
  payloadTemplate?: string
  parser: TorrentEngineParser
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

/** 一个搜索源 = 一份服务配置（设置页 CRUD + 云同步 collection 域 'torrent-search'，只同步 sources 不含历史） */
export interface TorrentSearchSourceConfig {
  /** crypto.randomUUID() 不可用时的降级 id（store 内生成） */
  id: string
  /** 用户可读名，如「我的 bitmagnet」 */
  name: string
  kind: TorrentSearchSourceKind
  /** 原始输入（容忍粘贴完整带 query 的 Torznab URL，请求前规范化）；web 源存 engineUrl */
  baseURL: string
  /** torznab 必填（Prowlarr/Jackett UI 里的 api key）；torrents-csv 无 */
  apiKey?: string
  /** web 源规则（纸鸢磁力 schema 子集）；缺 rule 的 web 源视为坏源不参与搜索 */
  rule?: TorrentEngineRule
  /** 最近改动时间（云同步 LWW + 插件导入 LWW，对齐 Site） */
  updatedAt?: number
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
