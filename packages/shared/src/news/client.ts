// packages/shared/src/news/client.ts
// 新闻协议客户端（纯函数为主，无 Pinia 依赖，vitest 直测）。
// 走 @zplayer/shared/core 的 HttpClient 注入点：desktop 直连（Electron 免 CORS）。
//
// 契约说明（AGENTS 惯例：外部 API 契约不 curl 验证就会以讹传讹）：
// - 60s API（vikiboss/60s，MIT）信封 {code, message, data}；实测（2026-09-27，fixtures 落档）：
//   weibo 的 data 是裸数组；/v2/60s 的 data 是对象 {date, news[], tip?, link?}，news 条目为
//   纯文本无外链；zhihu item 无 hot_value 数值只有 hot_value_desc；douyin/toutiao 带 cover；
//   错误是 HTTP 500 + JSON 信封（{code:500,...}），非 2xx 一律按 http 错误处理，不解析 body 信封。
// - RSS 解析走 fast-xml-parser（与 audio/rss.ts、torrent-search 同一配置，CDATA / 实体 /
//   命名空间前缀已实测覆盖）；36kr 的 /feed 实测返回 HTML 反爬页（200 + 垃圾 body），
//   解析前必须嗅探 HTML 并归为 parse 错误。
// - 阮一峰源对 UA 敏感（裸 UA 403）：desktop Electron 原生 Chromium UA 满足；mobile H5
//   （浏览器 UA）满足；其它传输形态（如 TV CapacitorHttp 原生 UA）接入前需复验。
//
// URL 组装一律走 URL 对象（不手拼查询串）；baseURL 来自用户配置，
// normalizeNewsBaseUrl 已保证仅 http/https（desktop 渲染层 fetch，无 shell 参与）。

import { XMLParser } from 'fast-xml-parser'
import { formatDisplayDatetime, normalizeHttpBaseUrl, proxyUrl, useHttpClient } from '../core'
import type { HotlistChannel, NewsDailyMeta, NewsErrorKind, NewsItem, RssFeedConfig } from './types'

export type NewsClientErrorKind = NewsErrorKind

export class NewsClientError extends Error {
  kind: NewsErrorKind
  statusCode?: number
  body?: unknown

  constructor(message: string, kind: NewsErrorKind, opts?: { statusCode?: number, body?: unknown }) {
    super(message)
    this.name = 'NewsClientError'
    this.kind = kind
    this.statusCode = opts?.statusCode
    this.body = opts?.body
  }
}

export const NEWS_60S_DEFAULT_BASE = 'https://60s.viki.moe'
export const NEWS_TIMEOUT = 15_000

/** RSS/XML 解析配置（照抄 audio/rss.ts，CDATA / 属性 / 实体 / 命名空间前缀实测覆盖） */
const XML_OPTS = {
  trimValues: true,
  textNodeName: '$text',
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  // 必须关：标题/链接里的纯数字串会被 Number 化（torrent-search 同款教训）；
  // 数值字段（hot_value 等）走 toNum 手动转换
  parseAttributeValue: false,
  // 保留 cdata 文本内容，避免 [CDATA[xxx]] 直接被吃掉
  cdataPropName: '__cdata',
} as const

// ─────────────────────────── 通用小工具 ───────────────────────────

/**
 * 规范化 60s 服务根地址：补协议、去尾斜杠、仅 http/https。
 * @throws NewsClientError(kind:'config')
 */
export function normalizeNewsBaseUrl(input: string): string {
  try {
    return normalizeHttpBaseUrl(input, { emptyMessage: '未配置热榜服务地址' })
  }
  catch (err) {
    throw new NewsClientError(err instanceof Error ? err.message : '热榜服务地址无效', 'config')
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

/** 按 key 去重保首条：微博同话题双条目（沸/新双 tag）、feed 重复输出同一条目都会撞 v-for key */
function dedupeByKey(items: NewsItem[]): NewsItem[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    if (seen.has(item.key)) return false
    seen.add(item.key)
    return true
  })
}

/** 仅放行 http(s)（防 javascript: 等伪协议进 UI 渲染/跳转路径） */
function safeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const s = raw.trim()
  return /^https?:\/\//i.test(s) ? s : undefined
}

/** HTML → 纯文本摘要：去标签、解实体（含数字/十六进制形态）、折叠空白、截断 */
const COMMON_ENTITIES: Record<string, string> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': '\'', '&nbsp;': ' ',
  '&hellip;': '…', '&mdash;': '—', '&ndash;': '–', '&middot;': '·',
  '&lsquo;': '‘', '&rsquo;': '’', '&ldquo;': '“', '&rdquo;': '”',
}

function decodeEntity(m: string): string {
  const lower = m.toLowerCase()
  if (COMMON_ENTITIES[lower]) return COMMON_ENTITIES[lower]
  const dec = lower.match(/^&#(\d+);$/)
  if (dec) {
    const code = Number(dec[1])
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  }
  const hex = lower.match(/^&#x([0-9a-f]+);$/)
  if (hex) {
    const code = Number.parseInt(hex[1], 16)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  }
  // 未知命名实体丢弃（不把 &oops; 原样漏进摘要）
  return ''
}

export function stripHtml(html: string, maxLen = 200): string {
  const text = html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, decodeEntity)
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text
}

/** 提取 HTML 里第一张 http(s) 图片地址（RSS description 内嵌封面，IT之家实测） */
export function extractFirstImage(html: string): string | undefined {
  const m = html.match(/<img[^>]*\ssrc=["']?(https?:\/\/[^"'\s>]+)/i)
  return m?.[1]
}

/** 热度数值 humanize：1233037 → '123.3万'（千以下原样，亿级 → 'x.x亿'） */
export function formatHotValue(n: number): string {
  if (n >= 1e8) return `${(n / 1e8).toFixed(1).replace(/\.0$/, '')}亿`
  if (n >= 1e4) return `${(n / 1e4).toFixed(1).replace(/\.0$/, '')}万`
  return String(n)
}

// ─────────────────────────── 60s 热榜 ───────────────────────────

interface HotlistJsonItem {
  title?: unknown
  hot_value?: unknown
  hot_value_desc?: unknown
  link?: unknown
  cover?: unknown
  detail?: unknown
  /** 抖音热点独有（'2026/09/26 19:28:32' 字符串）；头条无对应字段不臆造 */
  event_time?: unknown
}

interface HotlistEnvelope {
  code?: number
  message?: string
  data?: unknown
}

/**
 * 登录墙搜索链接改写：微博（s.weibo.com → 302 passport 登录墙）与抖音
 * （www.douyin.com/search → 强制登录弹窗）的第一方搜索入口实测无法免登录阅读
 * （2026-09-27 curl / 真机实测；m.weibo.cn 搜索页与 API 同墙）。
 * 热搜条目本质是话题关键词 → 改写为免登录的必应话题搜索（结果含新闻与站内讨论）；
 * 热搜出处仍由 item.sourceName 表达。仅命中已知墙形态时改写，直链原样保留
 * （头条 trending 聚合页实测免登录，不改）。
 */
const WALLED_SEARCH_PATTERNS: Partial<Record<HotlistChannel, RegExp>> = {
  weibo: /^https:\/\/s\.weibo\.com\//i,
  douyin: /^https:\/\/www\.douyin\.com\/search\//i,
}

function topicSearchUrl(title: string): string {
  return `https://www.bing.com/search?q=${encodeURIComponent(title)}`
}

/** 归一化一条热榜 item（weibo/zhihu/douyin/toutiao 共用；字段缺失不臆造） */
export function normalizeHotlistItem(
  raw: HotlistJsonItem,
  ctx: { channel: HotlistChannel, sourceName: string },
): NewsItem {
  const title = typeof raw?.title === 'string' ? raw.title.trim() : ''
  const walledPattern = WALLED_SEARCH_PATTERNS[ctx.channel]
  const isWalledSearch = Boolean(
    walledPattern
    && typeof raw?.link === 'string'
    && walledPattern.test(raw.link.trim()),
  )
  return {
    key: `${ctx.channel}:${title}`,
    title,
    url: safeHttpUrl(isWalledSearch ? topicSearchUrl(title) : raw?.link),
    sourceKind: 'hotlist',
    channelId: ctx.channel,
    sourceName: ctx.sourceName,
    hotValue: toNum(raw?.hot_value),
    hotLabel: typeof raw?.hot_value_desc === 'string' && raw.hot_value_desc.trim()
      ? raw.hot_value_desc.trim()
      : undefined,
    cover: safeHttpUrl(raw?.cover),
    summary: typeof raw?.detail === 'string' && raw.detail.trim()
      ? stripHtml(raw.detail)
      : undefined,
    publishedAt: formatDisplayDatetime(typeof raw?.event_time === 'string' ? raw.event_time : undefined),
  }
}

/**
 * 解析 60s 热榜信封。weibo 的 data 是裸数组、/v2/60s 的 data 是对象（date/news/tip/link），
 * 其余端点 data 为对象数组。返回 items + 日报级元信息（仅 /v2/60s）。
 */
export function parseHotlist(
  channel: HotlistChannel,
  payload: unknown,
  sourceName: string,
): { items: NewsItem[], daily?: NewsDailyMeta } {
  const envelope = payload as HotlistEnvelope
  if (!envelope || typeof envelope !== 'object' || envelope.code == null) {
    throw new NewsClientError('返回内容不是合法的热榜信封（缺少 code 字段）', 'parse', { body: payload })
  }
  if (envelope.code !== 200) {
    throw new NewsClientError(
      `热榜服务返回错误（code ${envelope.code}${envelope.message ? `：${envelope.message}` : ''}）`,
      'http',
      { body: payload },
    )
  }

  // /v2/60s：data 为 {date, news: string[], tip?, link?}
  if (channel === '60s') {
    const data = envelope.data as { date?: unknown, news?: unknown, tip?: unknown, link?: unknown } | undefined
    const news = Array.isArray(data?.news) ? data!.news : undefined
    if (!data || !news) {
      throw new NewsClientError('日报返回内容格式异常（缺少 news 字段）', 'parse', { body: payload })
    }
    const items = news
      .map(item => typeof item === 'string' ? item.trim() : '')
      .filter(Boolean)
      .map<NewsItem>(title => ({
        key: `60s:${title}`,
        title,
        sourceKind: 'hotlist',
        channelId: '60s',
        sourceName,
      }))
    const daily: NewsDailyMeta = {
      date: typeof data.date === 'string' ? data.date : '',
      tip: typeof data.tip === 'string' && data.tip.trim() ? data.tip.trim() : undefined,
      link: safeHttpUrl(data.link),
    }
    return { items, daily }
  }

  // 其余端点：data 为对象数组；空 title 条目丢弃（≥2 条会产生重复列表 key）
  const list = Array.isArray(envelope.data) ? envelope.data : undefined
  if (!list) {
    throw new NewsClientError('热榜返回内容格式异常（data 不是数组）', 'parse', { body: payload })
  }
  return {
    items: dedupeByKey(list
      .map(raw => normalizeHotlistItem(raw as HotlistJsonItem, { channel, sourceName }))
      .filter(item => item.title)),
  }
}

async function requestJson(url: string, timeout: number): Promise<unknown> {
  let res
  try {
    res = await useHttpClient().request<unknown>({
      url: proxyUrl(url),
      method: 'GET',
      headers: { accept: 'application/json' },
      timeout,
    })
  }
  catch (err) {
    throw new NewsClientError(err instanceof Error ? err.message : '请求失败', 'network', { body: err })
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new NewsClientError(`热榜服务异常（HTTP ${res.statusCode}）`, 'http', { statusCode: res.statusCode, body: res.data })
  }
  return res.data
}

/**
 * 拉取一个热榜频道。baseURL 为服务根（normalizeNewsBaseUrl 的产物）。
 * @throws NewsClientError config/network/http/parse
 */
export async function fetchHotlist(
  channel: HotlistChannel,
  baseURL: string,
  options: { timeout?: number } = {},
): Promise<{ items: NewsItem[], daily?: NewsDailyMeta }> {
  const base = normalizeNewsBaseUrl(baseURL)
  const url = new URL(`/v2/${channel}`, base).href
  const data = await requestJson(url, options.timeout ?? NEWS_TIMEOUT)
  return parseHotlist(channel, data, HOTLIST_SOURCE_NAMES[channel])
}

/** 频道展示名（归一化时挂到 item.sourceName，跨请求稳定） */
export const HOTLIST_SOURCE_NAMES: Record<HotlistChannel, string> = {
  '60s': '60秒读懂世界',
  weibo: '微博热搜',
  zhihu: '知乎热榜',
  douyin: '抖音热点',
  toutiao: '头条热榜',
}

// ─────────────────────────── RSS 订阅 ───────────────────────────

interface RssXmlItem {
  title?: unknown
  link?: unknown
  description?: unknown
  'content:encoded'?: unknown
  summary?: unknown
  content?: unknown
  pubDate?: unknown
  updated?: unknown
  published?: unknown
  'dc:date'?: unknown
}

interface AtomLinkNode {
  '@_href'?: string
  '@_rel'?: string
}

interface FeedXmlRoot {
  rss?: {
    channel?: {
      title?: unknown
      item?: RssXmlItem | RssXmlItem[]
    } | Array<{ title?: unknown, item?: RssXmlItem | RssXmlItem[] }>
  }
  feed?: {
    title?: unknown
    entry?: RssXmlItem | RssXmlItem[]
  }
}

/** RSS <link> 取文本；Atom <link> 节点取 href（rel=alternate 或无 rel） */
function linkOf(raw: RssXmlItem): string {
  const rssLink = textOf(raw.link)
  if (rssLink) return rssLink
  const nodes = asArray(raw.link as unknown as AtomLinkNode | AtomLinkNode[] | undefined)
  for (const node of nodes) {
    if (!node?.['@_href']) continue
    const rel = node['@_rel']
    if (!rel || rel === 'alternate') return node['@_href'].trim()
  }
  return ''
}

/** item 时间字段宽容取值：pubDate > updated > published > dc:date */
function dateOf(raw: RssXmlItem): unknown {
  return raw.pubDate ?? raw.updated ?? raw.published ?? raw['dc:date']
}

/**
 * 归一化一条 feed item（RSS 2.0 与 Atom 共用）。
 * 无合法 http(s) 链接的条目直接丢弃（新闻必须可跳转；60s 日报的无链接形态在 parseHotlist 处理）。
 */
export function normalizeRssItem(
  raw: RssXmlItem,
  ctx: { feedId: string, sourceName: string },
): NewsItem | null {
  const title = textOf(raw.title)
  const url = safeHttpUrl(linkOf(raw))
  if (!title || !url) return null

  const html = textOf(raw.description) || textOf(raw.summary) || textOf(raw.content) || textOf(raw['content:encoded'])
  const cover = extractFirstImage(html)

  return {
    key: `rss:${ctx.feedId}:${url}`,
    title,
    url,
    sourceKind: 'rss',
    feedId: ctx.feedId,
    sourceName: ctx.sourceName,
    cover,
    summary: html ? stripHtml(html) : undefined,
    publishedAt: formatDisplayDatetime(textOf(dateOf(raw))),
  }
}

/**
 * 解析 feed XML：RSS 2.0（rss>channel>item）与 Atom（feed>entry）双形态。
 * HTML 反爬页（36kr 实测：200 + <!DOCTYPE html>）在这里归为 parse 错误并给出可行动文案。
 */
export function parseFeed(xml: string, ctx: { feedId: string, sourceName: string }): NewsItem[] {
  const trimmed = xml.trimStart()
  if (/^<(!doctype|html)/i.test(trimmed)) {
    throw new NewsClientError('该地址返回的是网页而非订阅源（可能被反爬拦截或链接已失效）', 'parse', { body: xml.slice(0, 200) })
  }

  let root: FeedXmlRoot
  try {
    root = new XMLParser(XML_OPTS).parse(xml) as FeedXmlRoot
  }
  catch {
    throw new NewsClientError('返回内容不是合法的订阅源 XML', 'parse', { body: xml.slice(0, 200) })
  }

  const rssChannel = asArray(root?.rss?.channel)[0]
  if (rssChannel) {
    const items = asArray(rssChannel.item)
    if (!items.length) throw new NewsClientError('订阅源内容为空（没有 item）', 'parse', { body: xml.slice(0, 200) })
    return dedupeByKey(items.map(item => normalizeRssItem(item, ctx)).filter((v): v is NewsItem => v !== null))
  }

  const atomFeed = root?.feed
  if (atomFeed) {
    const entries = asArray(atomFeed.entry)
    if (!entries.length) throw new NewsClientError('订阅源内容为空（没有 entry）', 'parse', { body: xml.slice(0, 200) })
    return dedupeByKey(entries.map(entry => normalizeRssItem(entry, ctx)).filter((v): v is NewsItem => v !== null))
  }

  throw new NewsClientError('返回内容不是合法的订阅源（缺少 channel/entry）', 'parse', { body: xml.slice(0, 200) })
}

/**
 * 拉取一个 RSS 订阅源。
 * @throws NewsClientError config/network/http/parse
 */
export async function fetchFeed(
  feed: { url: string, id: string, name: string },
  options: { timeout?: number } = {},
): Promise<NewsItem[]> {
  if (!feed.url.trim()) throw new NewsClientError('订阅源地址不能为空', 'config')
  // 轻校验（协议白名单）而非 normalizeHttpBaseUrl——后者会削掉尾斜杠，
  // 个别强依赖尾斜杠的源会 404；feed 是完整 URL，语义与「服务根地址」不同
  let url: string
  try {
    const u = new URL(feed.url.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol')
    url = u.href
  }
  catch {
    throw new NewsClientError('订阅源地址无效（需 http/https 完整 URL）', 'config')
  }

  let res
  try {
    res = await useHttpClient().request<string>({
      url: proxyUrl(url),
      method: 'GET',
      headers: { accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' },
      timeout: options.timeout ?? NEWS_TIMEOUT,
    })
  }
  catch (err) {
    throw new NewsClientError(err instanceof Error ? err.message : '请求失败', 'network', { body: err })
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new NewsClientError(`订阅源异常（HTTP ${res.statusCode}）`, 'http', { statusCode: res.statusCode, body: res.data })
  }
  if (typeof res.data !== 'string' || !res.data.trim()) {
    throw new NewsClientError('订阅源返回内容为空', 'parse', { statusCode: res.statusCode, body: res.data })
  }
  return parseFeed(res.data, { feedId: feed.id, sourceName: feed.name })
}

// ─────────────────────────── 预设源（内置，设置页可停用） ───────────────────────────

/**
 * 预设 RSS 清单 = 2026-09-27 实测 200 且内容新鲜（当月更新）的源。
 * 36氪（HTML 反爬页）/WSJ（stale）/人民网（停更）/知乎 RSS（间歇空）实测否决，
 * 证据与过程见 specs/2026-09-27-news-module-design.md §1.1。
 */
export const PRESET_FEEDS: RssFeedConfig[] = [
  { id: 'preset-ithome', name: 'IT之家', url: 'https://www.ithome.com/rss', builtIn: true, enabled: true },
  { id: 'preset-sspai', name: '少数派', url: 'https://sspai.com/feed', builtIn: true, enabled: true },
  { id: 'preset-ifanr', name: '爱范儿', url: 'https://www.ifanr.com/feed', builtIn: true, enabled: true },
  { id: 'preset-geekpark', name: '极客公园', url: 'https://www.geekpark.net/rss', builtIn: true, enabled: true },
  { id: 'preset-ruanyifeng', name: '阮一峰·网络日志', url: 'https://www.ruanyifeng.com/blog/atom.xml', builtIn: true, enabled: true },
]
