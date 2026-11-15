// packages/shared/src/torrent-search/client.ts
// 磁力索引协议客户端（纯函数为主，无 Pinia 依赖，vitest 直测）。
// 走 @zplayer/shared/core 的 HttpClient 注入点：desktop 直连（Electron 免 CORS），
// mobile H5 经 proxyUrl 包装走 /__proxy/（本模块当前仅 desktop 消费）。
//
// 契约说明（AGENTS 惯例：外部 API 契约不 curl 验证就会以讹传讹）：
// - Torznab 是稳定的公开协议（newznab 派生，RSS 2.0 + torznab: 命名空间），
//   XML 解析走 fast-xml-parser（与 audio/rss.ts 同一配置，CDATA / 属性 / 命名空间前缀已验证）；
// - <error code="..."/> 是 Torznab 标准的 2xx 错误形态（Jackett 鉴权失败常用），必须显式处理；
// - torrents-csv 的 /service/search 字段名（infohash/size_bytes/created_unix…）来自上游源码，
//   尚未对真实实例核验，实施验收时 curl 一次真实实例对齐字段（见 specs/2026-09-27 §6.3）。
//
// URL 组装一律走 URL 对象 + searchParams（不手拼查询串）；端点来自用户配置，
// normalizeHttpBaseUrl 已保证仅 http/https（desktop 渲染层 fetch，无 shell 参与）。

import { XMLParser } from 'fast-xml-parser'
import { formatDisplayDatetime, formatUnixDatetime, normalizeHttpBaseUrl, proxyUrl, useHttpClient } from '../core'
import { panSearch, PanError } from '../pan/client'
import { searchWeb } from './web-rule'
import { APIBAY_DEFAULT_BASE_URL, TORRENT_CATEGORY_LABELS } from './types'
import type { TorrentEngineRule, TorrentSearchResult, TorrentSearchSourceKind } from './types'

export type TorrentSearchErrorKind = 'config' | 'auth' | 'http' | 'network' | 'parse'

export class TorrentSearchError extends Error {
  kind: TorrentSearchErrorKind
  statusCode?: number
  body?: unknown

  constructor(message: string, kind: TorrentSearchErrorKind, opts?: { statusCode?: number, body?: unknown }) {
    super(message)
    this.name = 'TorrentSearchError'
    this.kind = kind
    this.statusCode = opts?.statusCode
    this.body = opts?.body
  }
}

export const TORRENT_SEARCH_TIMEOUT = 20_000
const CAPS_TIMEOUT = 10_000

/** Torznab RSS 解析配置（照抄 audio/rss.ts，CDATA / 属性 / 命名空间前缀实测覆盖） */
const XML_OPTS = {
  trimValues: true,
  textNodeName: '$text',
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  // 必须关：infohash 可能是纯数字形态（如 32 位 base32 全 '7'），parseAttributeValue
  // 会把它 Number 化成科学计数法字符串，静默损坏数据；数值字段（seeders/size）走 toNum 手动转换
  parseAttributeValue: false,
  // 保留 cdata 文本内容，避免 [CDATA[xxx]] 直接被吃掉
  cdataPropName: '__cdata',
} as const

// ─────────────────────────── 通用小工具 ───────────────────────────

/** 用户常从 Prowlarr/Jackett UI 直接复制完整 Torznab URL（含 ?apikey=…&t=…），
 * 剥离这些已知查询参数、保留其余（自定义路径参数），避免与客户端拼的 query 冲突。 */
const TORZNAB_QUERY_KEYS = new Set(['t', 'q', 'apikey', 'limit', 'offset', 'cat', 'imdbid', 'tmdbid', 'season', 'ep'])

/** 在 URL 对象上增删 query 后取 href（统一出口，杜绝手拼查询串） */
function urlHrefWith(url: URL, params: Record<string, string | undefined>): string {
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) url.searchParams.delete(k)
    else url.searchParams.set(k, v)
  }
  return url.href
}

/**
 * 规范化 Torznab API 端点：补协议、去尾斜杠、剥离已知查询参数。
 * @throws TorrentSearchError(kind:'config')
 */
export function normalizeTorznabEndpoint(input: string): string {
  let base: string
  try {
    base = normalizeHttpBaseUrl(input, { emptyMessage: '未配置 Torznab 搜索源地址' })
  }
  catch (err) {
    throw new TorrentSearchError(err instanceof Error ? err.message : '搜索源地址无效', 'config')
  }
  try {
    const u = new URL(base)
    const keysToDelete: string[] = []
    u.searchParams.forEach((_value, key) => {
      if (TORZNAB_QUERY_KEYS.has(key.toLowerCase())) keysToDelete.push(key)
    })
    for (const k of keysToDelete) u.searchParams.delete(k)
    return u.href
  }
  catch {
    // 不吞：带病端点会在搜索时才以 network 类报错，报错点位远离犯错点位
    throw new TorrentSearchError('服务地址不是合法的 URL', 'config')
  }
}

/** 规范化 torrents-csv 服务根地址（容忍粘贴成完整 /service/search 端点） */
export function normalizeTorrentsCsvBaseUrl(input: string): string {
  let base: string
  try {
    base = normalizeHttpBaseUrl(input, { emptyMessage: '未配置 torrents-csv 服务地址' })
  }
  catch (err) {
    throw new TorrentSearchError(err instanceof Error ? err.message : '搜索源地址无效', 'config')
  }
  return base.replace(/\/service\/search\/?$/, '')
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/** RFC4648 base32（btih 32 位形态）→ 40 位小写 hex；非法输入返回 null（写法对齐 desktop torrent-service.js） */
export function base32ToHex(input: string): string | null {
  const s = input.toUpperCase().replace(/=+$/, '')
  if (!/^[A-Z2-7]+$/.test(s)) return null
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const ch of s) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(ch)
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  const hex = bytes.map(b => b.toString(16).padStart(2, '0')).join('')
  return hex.length === 40 ? hex : null
}

/** 40 位 hex / 32 位 base32 → 小写 40 位 hex；非法返回 null */
export function normalizeInfohash(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  if (/^[0-9a-fA-F]{40}$/.test(s)) return s.toLowerCase()
  if (/^[a-zA-Z2-7]{32}$/.test(s)) return base32ToHex(s)
  return null
}

/** 从 magnet 链接提取 btih infohash（小写 hex）；无 xt / 非法返回 null */
export function parseMagnetInfohash(magnet: string): string | null {
  const m = magnet.match(/xt=urn:btih:([A-Za-z0-9]+)/i)
  return m ? normalizeInfohash(m[1]) : null
}

/** infohash → 最小 magnet（不补 tracker：desktop torrent-service 有 DEFAULT_ANNOUNCE 兜底，DHT 可寻址）。
 * magnet 是非 HTTP URI，不能用 URL/URLSearchParams 组装（form-urlencoded 序列化会把
 * urn:btih 的冒号编成 %3A、空格编成 +，破坏 magnet 惯用形态）；infohash 已白名单校验。 */
export function magnetFromInfohash(infoHash: string, name?: string): string {
  const dn = name ? `&dn=${encodeURIComponent(name)}` : ''
  return `magnet:?xt=urn:btih:${infoHash}${dn}`
}

// ─────────────────────────── Torznab ───────────────────────────

interface XmlAttrLike {
  '@_name'?: string | number
  '@_value'?: string | number
}

interface TorznabXmlItem {
  title?: unknown
  guid?: unknown
  link?: unknown
  pubDate?: unknown
  size?: unknown
  enclosure?: { '@_url'?: string, '@_length'?: string | number } | Array<{ '@_url'?: string, '@_length'?: string | number }>
  'torznab:attr'?: XmlAttrLike | XmlAttrLike[]
}

interface TorznabXmlRoot {
  rss?: {
    channel?: {
      title?: unknown
      item?: TorznabXmlItem | TorznabXmlItem[]
    } | Array<{ title?: unknown, item?: TorznabXmlItem | TorznabXmlItem[] }>
  }
  error?: { '@_code'?: string | number, '@_description'?: string }
  caps?: {
    server?: { '@_title'?: string, '@_version'?: string }
    searching?: { search?: { '@_available'?: string | boolean } }
  }
}

/** xml 节点取文本（string / number / CDATA / #text-$text 混合形态） */
function textOf(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number') return String(v)
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (typeof o.__cdata === 'string') return o.__cdata.trim()
    const t = o['#text'] ?? o.$text
    if (typeof t === 'string') return t.trim()
    if (typeof t === 'number') return String(t)
  }
  return ''
}

function asArray<T>(v: T | T[] | undefined): T[] {
  if (!v) return []
  return Array.isArray(v) ? v : [v]
}

function toNum(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : Number(typeof v === 'string' ? v.trim() : NaN)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

/** torznab:attr 集合 → name→value 映射 */
function attrMapOf(item: TorznabXmlItem): Record<string, string> {
  const map: Record<string, string> = {}
  for (const attr of asArray(item['torznab:attr'])) {
    const name = attr?.['@_name']
    const value = attr?.['@_value']
    if (name != null && value != null) map[String(name).toLowerCase()] = String(value).trim()
  }
  return map
}

/** tt + 7~8 位数字（apibay imdb 字段 / torznab imdbid attr）；空串/非法 → undefined */
export function normalizeImdbId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const s = raw.trim()
  return /^tt\d{7,8}$/.test(s) ? s : undefined
}

export interface ReleaseNameParts {
  title: string
  year?: string
}

/**
 * 从 release 名解析「片名 + 年份」（TMDB 搜索兜底用）：
 * 点/下划线还原空格，取第一个独立 4 位年份数字（19xx/20xx，前后非数字）之前的串作片名；
 * 无年份整名返回（tmdbSearch 的 cleanTmdbKeyword 自会再去噪）。
 * "Interstellar.2014.2160p.PROPER" → { title: "Interstellar", year: "2014" }
 */
export function parseReleaseName(name: string): ReleaseNameParts {
  // lookbehind 断言当前仅 desktop 消费本模块（mobile/tv 未 import；老 WebKit 不支持会 SyntaxError
  // 炸模块）——若将来放开跨端引用，需改写为 (^|[^a-z0-9]) 捕获组形态并调整 index 偏移
  const spaced = name.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim()
  const m = spaced.match(/(?<![a-z0-9])(19\d{2}|20\d{2})(?![a-z0-9])/i)
  if (m && m.index !== undefined) {
    const title = spaced.slice(0, m.index).replace(/[\s\-([.]+$/, '').trim()
    if (title.length >= 2) return { title, year: m[1] }
  }
  return { title: spaced }
}

/**
 * 归一化一条 Torznab item。magnet 优先级：attr magneturl > enclosure（magnet: 前缀）>
 * link（magnet: 前缀）> 由 infohash 拼；无 magnet 且无 infohash 的 item 保留（downloadable: false）。
 */
export function normalizeTorznabItem(
  raw: TorznabXmlItem,
  ctx: { sourceId: string, sourceName: string },
): TorrentSearchResult {
  const attrs = attrMapOf(raw)
  const name = textOf(raw.title) || '未命名资源'

  const enclosure = asArray(raw.enclosure)[0]
  const enclosureUrl = typeof enclosure?.['@_url'] === 'string' ? enclosure['@_url'].trim() : ''
  const link = textOf(raw.link)

  let magnetURI: string | undefined
  if (attrs.magneturl && attrs.magneturl.startsWith('magnet:')) magnetURI = attrs.magneturl
  else if (enclosureUrl.startsWith('magnet:')) magnetURI = enclosureUrl
  else if (/^magnet:/i.test(link)) magnetURI = link

  let infoHash = normalizeInfohash(attrs.infohash) ?? undefined
  if (!infoHash && magnetURI) infoHash = parseMagnetInfohash(magnetURI) ?? undefined
  if (!magnetURI && infoHash) magnetURI = magnetFromInfohash(infoHash, name)

  const size = toNum(enclosure?.['@_length']) ?? toNum(raw.size) ?? toNum(attrs.size)
  const seeders = toNum(attrs.seeders)
  const peers = toNum(attrs.peers)
  const leechers = toNum(attrs.leechers) ?? (seeders != null && peers != null && peers >= seeders ? peers - seeders : undefined)

  const catRaw = attrs.category?.split(',')[0]?.trim() ?? ''
  const category = catRaw ? (TORRENT_CATEGORY_LABELS[catRaw] ?? catRaw) : undefined

  const pageUrl = /^https?:\/\//i.test(link) ? link : undefined
  const key = infoHash ?? `${ctx.sourceId}|${magnetURI ?? pageUrl ?? name}`

  return {
    key,
    name,
    sourceId: ctx.sourceId,
    sourceName: ctx.sourceName,
    magnetURI,
    infoHash,
    size,
    seeders,
    leechers,
    publishedAt: formatDisplayDatetime(textOf(raw.pubDate)),
    category,
    imdbId: normalizeImdbId(attrs.imdbid),
    pageUrl,
    downloadable: Boolean(magnetURI || infoHash),
  }
}

/** Torznab 标准 2xx 错误节点（<error code="…" description="…"/>）：10x → auth，其余 → http */
function throwIfTorznabError(root: TorznabXmlRoot): void {
  if (!root?.error) return
  const code = String(root.error['@_code'] ?? '')
  const desc = textOf(root.error['@_description']) || '服务返回错误'
  // 100/101/102 = newznab 标准鉴权错误段
  throw new TorrentSearchError(desc, code.startsWith('10') ? 'auth' : 'http', { body: root.error })
}

/** 解析 Torznab XML（search 响应）。2xx 内的 <error> 节点按 Torznab 标准映射为 auth/http 错误。 */
export function parseTorznabFeed(xml: string, ctx: { sourceId: string, sourceName: string }): TorrentSearchResult[] {
  let root: TorznabXmlRoot
  try {
    root = new XMLParser(XML_OPTS).parse(xml) as TorznabXmlRoot
  }
  catch {
    throw new TorrentSearchError('返回内容不是合法的 Torznab RSS（请确认端点类型）', 'parse', { body: xml.slice(0, 200) })
  }

  throwIfTorznabError(root)

  const channel = asArray(root?.rss?.channel)[0]
  if (!channel) {
    throw new TorrentSearchError('返回内容不是合法的 Torznab RSS（缺少 channel）', 'parse', { body: xml.slice(0, 200) })
  }
  return asArray(channel.item).map(item => normalizeTorznabItem(item, ctx))
}

/** Torznab caps 探测结果（设置页「测试连接」展示用） */
export interface TorznabCaps {
  title?: string
  version?: string
  searchAvailable: boolean
}

/** 解析 caps XML；caps 节点缺失时抛 parse 错误（调用方按源类型区分文案） */
export function parseTorznabCaps(xml: string): TorznabCaps {
  let root: TorznabXmlRoot
  try {
    root = new XMLParser(XML_OPTS).parse(xml) as TorznabXmlRoot
  }
  catch {
    throw new TorrentSearchError('返回内容不是合法的 Torznab caps（请确认端点类型）', 'parse', { body: xml.slice(0, 200) })
  }
  // caps 同样会带 <error>（Jackett/Prowlarr 鉴权失败），不处理会被误报成「格式异常」
  throwIfTorznabError(root)
  const caps = root?.caps
  if (!caps) throw new TorrentSearchError('返回内容缺少 caps 节点', 'parse', { body: xml.slice(0, 200) })
  const available = caps.searching?.search?.['@_available']
  return {
    title: caps.server?.['@_title'] || undefined,
    version: caps.server?.['@_version'] || undefined,
    searchAvailable: available === true || available === 'true' || available === 'yes',
  }
}

async function requestText(url: string, timeout: number): Promise<string> {
  let res
  try {
    res = await useHttpClient().request<string>({
      url: proxyUrl(url),
      method: 'GET',
      headers: { accept: 'application/rss+xml, application/xml, text/xml, */*' },
      timeout,
    })
  }
  catch (err) {
    throw new TorrentSearchError(err instanceof Error ? err.message : '搜索请求失败', 'network', { body: err })
  }
  if (res.statusCode === 401 || res.statusCode === 403) {
    throw new TorrentSearchError('apiKey 无效或缺少权限', 'auth', { statusCode: res.statusCode, body: res.data })
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new TorrentSearchError(`服务异常（HTTP ${res.statusCode}）`, 'http', { statusCode: res.statusCode, body: res.data })
  }
  if (typeof res.data !== 'string' || !res.data.trim()) {
    throw new TorrentSearchError('服务返回内容格式异常（非 XML）', 'parse', { statusCode: res.statusCode, body: res.data })
  }
  return res.data
}

export interface TorznabSearchOptions {
  limit?: number
  offset?: number
  timeout?: number
}

/**
 * Torznab 搜索。endpoint 为完整 Torznab API 端点（normalizeTorznabEndpoint 的产物）。
 * apiKey 留空时容忍自建无鉴权实例，由服务端自行判定（Jackett/Prowlarr 会给 auth 错误）。
 * @throws TorrentSearchError config/auth/http/network/parse
 */
export async function searchTorznab(
  config: { endpoint: string, apiKey?: string, sourceId: string, sourceName: string },
  kw: string,
  options: TorznabSearchOptions = {},
): Promise<TorrentSearchResult[]> {
  const keyword = kw.trim()
  if (!keyword) throw new TorrentSearchError('搜索关键词不能为空', 'config')
  const url = urlHrefWith(new URL(normalizeTorznabEndpoint(config.endpoint)), {
    t: 'search',
    q: keyword,
    apikey: config.apiKey?.trim() || undefined,
    limit: String(options.limit ?? 100),
    offset: String(options.offset ?? 0),
  })
  const xml = await requestText(url, options.timeout ?? TORRENT_SEARCH_TIMEOUT)
  return parseTorznabFeed(xml, { sourceId: config.sourceId, sourceName: config.sourceName })
}

/** Torznab caps 探测（设置页「测试连接」）。@throws TorrentSearchError */
export async function capsTorznab(
  config: { endpoint: string, apiKey?: string },
  timeout = CAPS_TIMEOUT,
): Promise<TorznabCaps> {
  const url = urlHrefWith(new URL(normalizeTorznabEndpoint(config.endpoint)), {
    t: 'caps',
    apikey: config.apiKey?.trim() || undefined,
  })
  const xml = await requestText(url, timeout)
  return parseTorznabCaps(xml)
}

// ─────────────────────────── torrents-csv ───────────────────────────

interface TorrentsCsvJsonItem {
  infohash?: string
  name?: string
  size_bytes?: number | string
  created_unix?: number | string
  seeders?: number | string
  leechers?: number | string
  completed?: number | string
  scraped_date?: number | string
}

/**
 * torrents-csv 搜索（GET /service/search?q=…&size=…，无鉴权无 caps）。
 * 字段名以上游源码为准，验收时与真实实例对齐（见文件头契约说明）。
 * @throws TorrentSearchError
 */
export async function searchTorrentsCsv(
  config: { baseURL: string, sourceId: string, sourceName: string },
  kw: string,
  options: { size?: number, timeout?: number } = {},
): Promise<TorrentSearchResult[]> {
  const keyword = kw.trim()
  if (!keyword) throw new TorrentSearchError('搜索关键词不能为空', 'config')
  const base = normalizeTorrentsCsvBaseUrl(config.baseURL)
  // 两参 URL 构造器挂 /service/search：base 为服务根（docker 部署即根路径）
  const url = urlHrefWith(new URL('/service/search', base), {
    q: keyword,
    size: String(options.size ?? 100),
  })

  let res
  try {
    res = await useHttpClient().request<any>({
      url: proxyUrl(url),
      method: 'GET',
      headers: { accept: 'application/json' },
      timeout: options.timeout ?? TORRENT_SEARCH_TIMEOUT,
    })
  }
  catch (err) {
    throw new TorrentSearchError(err instanceof Error ? err.message : '搜索请求失败', 'network', { body: err })
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new TorrentSearchError(`服务异常（HTTP ${res.statusCode}）`, 'http', { statusCode: res.statusCode, body: res.data })
  }
  const data = res.data
  const torrents: TorrentsCsvJsonItem[] | undefined = Array.isArray(data?.torrents) ? data.torrents : undefined
  if (!torrents) {
    throw new TorrentSearchError('服务返回内容格式异常（缺少 torrents 字段，请确认端点类型）', 'parse', { statusCode: res.statusCode, body: data })
  }

  return torrents
    .map((raw): TorrentSearchResult | null => {
      const infoHash = normalizeInfohash(raw?.infohash)
      const name = typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim() : '未命名资源'
      const magnetURI = infoHash ? magnetFromInfohash(infoHash, name) : undefined
      return {
        key: infoHash ?? `${config.sourceId}|${name}`,
        name,
        sourceId: config.sourceId,
        sourceName: config.sourceName,
        magnetURI,
        infoHash: infoHash ?? undefined,
        size: toNum(raw?.size_bytes),
        seeders: toNum(raw?.seeders),
        leechers: toNum(raw?.leechers),
        publishedAt: formatUnixDatetime(raw?.created_unix),
        pageUrl: undefined,
        downloadable: Boolean(magnetURI),
      }
    })
    .filter((r): r is TorrentSearchResult => r !== null)
}

// ─────────────────────────── 内置 TPB 索引（apibay） ───────────────────────────

interface ApibayJsonItem {
  name?: string
  info_hash?: string
  leechers?: string | number
  seeders?: string | number
  size?: string | number
  num_files?: string | number
  added?: string | number
  status?: string
  category?: string
  imdb?: string
}

/** TPB 细分类码 → 中文（2026-09-27 实测返回形态；未列出的走主类，再未列出原样保留） */
const APIBAY_CATEGORY_LABELS: Record<string, string> = {
  '101': '音乐', '104': '音乐', '105': '音乐',
  '201': '电影', '205': '剧集', '207': '电影', '208': '剧集', '209': '电影',
  '301': '软件', '302': '软件', '306': '软件',
  '401': '游戏', '408': '游戏',
  '501': '书籍', '502': '漫画',
  '601': '成人',
}
/** TPB 主类码（细码未命中时取整百） */
const APIBAY_MAIN_CATEGORY_LABELS: Record<string, string> = {
  '100': '音乐', '200': '电影', '300': '软件', '400': '游戏', '500': '其他', '600': '成人',
}

function apibayCategoryLabel(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const code = raw.trim()
  if (!code) return undefined
  if (APIBAY_CATEGORY_LABELS[code]) return APIBAY_CATEGORY_LABELS[code]
  const main = `${Math.floor(Number(code) / 100) * 100}`
  return APIBAY_MAIN_CATEGORY_LABELS[main] ?? code
}

/**
 * 内置 TPB 索引源（ThePirateBay 官方 API）。GET {base}/q.php?q={keyword}，无鉴权。
 * 契约（2026-09-27 实测 apibay.org）：返回数组，字段全是字符串数字；
 * **零结果是 `[{"name":"No results found","info_hash":""}]`** 特殊形态，必须返回 []；
 * info_hash 为大写 40 hex；无 magnet 字段，由 infohash + name 拼装（DHT 可寻址）。
 * @throws TorrentSearchError config/http/network/parse
 */
export async function searchApibay(
  config: { baseURL?: string, sourceId: string, sourceName: string },
  kw: string,
  options: { timeout?: number } = {},
): Promise<TorrentSearchResult[]> {
  const keyword = kw.trim()
  if (!keyword) throw new TorrentSearchError('搜索关键词不能为空', 'config')
  const base = normalizeHttpBaseUrl(config.baseURL?.trim() || APIBAY_DEFAULT_BASE_URL)
  // 绝对路径解析：base 带路径时路径会被丢弃（当前官方域名无路径，不可达此坑；镜像若开放配置需改相对拼接）
  const url = urlHrefWith(new URL('/q.php', base), { q: keyword })

  let res
  try {
    res = await useHttpClient().request<any>({
      url: proxyUrl(url),
      method: 'GET',
      headers: { accept: 'application/json' },
      timeout: options.timeout ?? TORRENT_SEARCH_TIMEOUT,
    })
  }
  catch (err) {
    throw new TorrentSearchError(err instanceof Error ? err.message : '搜索请求失败', 'network', { body: err })
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new TorrentSearchError(`服务异常（HTTP ${res.statusCode}）`, 'http', { statusCode: res.statusCode, body: res.data })
  }
  // data 形态随端 HttpClient 而异：desktop/mobile 会自动解析 JSON 为对象，代理链可能给字符串——
  // 字符串时手动 parse 兜底，保证三端一致
  let data: unknown = res.data
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data)
    }
    catch {
      throw new TorrentSearchError('服务返回内容格式异常（非 JSON，请确认端点类型）', 'parse', { statusCode: res.statusCode, body: (data as string).slice(0, 200) })
    }
  }
  if (!Array.isArray(data)) {
    throw new TorrentSearchError('服务返回内容格式异常（非 JSON 数组，请确认端点类型）', 'parse', { statusCode: res.statusCode, body: data })
  }

  return (data as ApibayJsonItem[])
    .map((raw): TorrentSearchResult | null => {
      const infoHash = normalizeInfohash(raw?.info_hash)
      if (!infoHash) return null // 覆盖 "No results found" 占位条目（无 info_hash）与畸形条目
      const name = typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim() : '未命名资源'
      return {
        key: infoHash,
        name,
        sourceId: config.sourceId,
        sourceName: config.sourceName,
        magnetURI: magnetFromInfohash(infoHash, name),
        infoHash,
        size: toNum(raw?.size),
        seeders: toNum(raw?.seeders),
        leechers: toNum(raw?.leechers),
        publishedAt: formatUnixDatetime(raw?.added),
        category: apibayCategoryLabel(typeof raw?.category === 'string' || typeof raw?.category === 'number' ? String(raw.category) : undefined),
        imdbId: normalizeImdbId(raw?.imdb),
        pageUrl: undefined,
        downloadable: true,
      }
    })
    .filter((r): r is TorrentSearchResult => r !== null)
}

// ─────────────────────────── 内置聚合（pansou） ───────────────────────────

/** magnet 的 dn= 显示名（TG 聚合的磁力普遍带 dn；不能用 URLSearchParams——form 编码会把 %20/+ 混淆） */
export function extractMagnetDn(magnet: string): string | undefined {
  const m = magnet.match(/[?&]dn=([^&]+)/i)
  if (!m) return undefined
  try {
    const dn = decodeURIComponent(m[1]).trim()
    return dn || undefined
  }
  catch {
    return undefined
  }
}

/** pansou 聚合抓取较慢（TG + 插件并发），比 pan 默认超时再放宽 */
const PANSOU_SEARCH_TIMEOUT = 30_000

/**
 * 内置聚合默认源：复用网盘搜索页配置的 pansou 服务（desktop 自动拉起内置实例），
 * 搜其磁力类型（cloud_types=['magnetic']）并把 PanLink 归一化为 TorrentSearchResult。
 * pansou 不提供 seeders/size（显示「做种未知」）；只认 magnet: 形态链接（其余不可下载，丢弃）。
 * @throws TorrentSearchError config（服务未就绪）；panSearch 的 PanError 按 kind/message
 *   原样转成 TorrentSearchError（两类错误的 kind 集合一致：config/auth/http/network/parse），
 *   不折叠成 network——UI 依赖 kind 区分「鉴权/格式/网络」文案与动作。
 */
export async function searchPansou(
  config: { baseURL: string, token?: string, sourceId: string, sourceName: string },
  kw: string,
  options: { timeout?: number } = {},
): Promise<TorrentSearchResult[]> {
  if (!config.baseURL.trim()) {
    throw new TorrentSearchError('聚合服务未就绪，请稍后重试（或在设置中检查网盘搜索服务）', 'config')
  }
  let res
  try {
    res = await panSearch(
      { baseURL: config.baseURL, token: config.token ?? '' },
      kw,
      { cloudTypes: ['magnetic'], timeout: options.timeout ?? PANSOU_SEARCH_TIMEOUT },
    )
  }
  catch (err) {
    if (err instanceof PanError) {
      throw new TorrentSearchError(err.message, err.kind, { statusCode: err.statusCode, body: err.body })
    }
    throw err
  }

  const results: TorrentSearchResult[] = []
  for (const item of res.results) {
    for (const link of item.links) {
      if (!/^magnet:/i.test(link.url)) continue
      const infoHash = parseMagnetInfohash(link.url) ?? undefined
      const name = link.workTitle ?? extractMagnetDn(link.url) ?? item.title
      results.push({
        key: infoHash ?? `${config.sourceId}|${link.url}`,
        name,
        sourceId: config.sourceId,
        sourceName: config.sourceName,
        magnetURI: link.url,
        infoHash,
        publishedAt: link.datetime ?? item.datetime,
        // 消息标题与关键词同语言（磁力 dn 常为英文），相关性排序的主要文本信号
        contextTitle: item.title,
        downloadable: true,
      })
    }
  }
  return results
}

// ─────────────────────────── 多源聚合 ───────────────────────────

/** 源 id → 协议分发（store 持有的 kind 决定走哪个适配器） */
export function searchSource(
  config: { id: string, name: string, kind: TorrentSearchSourceKind, baseURL: string, apiKey?: string, rule?: TorrentEngineRule },
  kw: string,
  options: { timeout?: number } = {},
): Promise<TorrentSearchResult[]> {
  if (config.kind === 'web') {
    return searchWeb(
      { rule: config.rule as TorrentEngineRule, baseURL: config.baseURL, sourceId: config.id, sourceName: config.name },
      kw,
      options,
    )
  }
  if (config.kind === 'torznab') {
    return searchTorznab(
      { endpoint: config.baseURL, apiKey: config.apiKey, sourceId: config.id, sourceName: config.name },
      kw,
      options,
    )
  }
  return searchTorrentsCsv({ baseURL: config.baseURL, sourceId: config.id, sourceName: config.name }, kw, options)
}

/**
 * 多源结果合并：按 key 去重；同 infohash 多源命中时合并来源徽标（「A + B」）、seeders 取大、
 * 空字段补齐。保持先到先得的顺序。纯函数，vitest 直测。
 */
export function mergeSearchResults(existing: TorrentSearchResult[], incoming: TorrentSearchResult[]): TorrentSearchResult[] {
  const byKey = new Map<string, TorrentSearchResult>()
  for (const r of existing) byKey.set(r.key, { ...r })

  for (const r of incoming) {
    const hit = byKey.get(r.key)
    if (!hit) {
      byKey.set(r.key, { ...r })
      continue
    }
    // 同一种子：来源合并（同源重复不叠加）、热度取大、缺字段补齐
    if (!hit.sourceName.includes(r.sourceName)) hit.sourceName = `${hit.sourceName} + ${r.sourceName}`
    const seedMax = [hit.seeders, r.seeders].filter((v): v is number => v != null)
    hit.seeders = seedMax.length ? Math.max(...seedMax) : undefined
    const leechMax = [hit.leechers, r.leechers].filter((v): v is number => v != null)
    hit.leechers = leechMax.length ? Math.max(...leechMax) : undefined
    hit.magnetURI = hit.magnetURI ?? r.magnetURI
    hit.infoHash = hit.infoHash ?? r.infoHash
    // 增强入口与相关性信号也是合并收益：先落地副本缺 imdb/消息标题时由后到副本补齐
    hit.imdbId = hit.imdbId ?? r.imdbId
    hit.contextTitle = hit.contextTitle ?? r.contextTitle
    hit.size = hit.size ?? r.size
    hit.publishedAt = hit.publishedAt ?? r.publishedAt
    hit.category = hit.category ?? r.category
    hit.pageUrl = hit.pageUrl ?? r.pageUrl
    hit.downloadable = hit.downloadable || r.downloadable
  }
  return [...byKey.values()]
}
