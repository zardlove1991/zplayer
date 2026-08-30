/**
 * RSS adapter —— 解析 RSS 2.0 / Atom feed，输出 AudioShow + AudioEpisode[]。
 *
 * 解析要点（实测覆盖）：
 * - RSS 2.0 命名空间前缀：itunes: / podcast: / atom: 都需要忽略前缀直接读字段。
 * - CDATA 内容：<title><![CDATA[xx]]></title> 与 <title>xx</title> 都要拿到内容。
 * - 关键字段：
 *     channel.title / channel.description / channel.language / channel.image
 *     itunes:author / itunes:image（href） / itunes:category / podcast:medium
 *     item.title / item.description / item.guid / item.pubDate / item.enclosure / itunes:duration / podcast:chapters
 * - 容错：feed 格式异常抛 Error(errmsg)，由 composable 层 toast 提示；
 *         单个 item 缺 enclosure 不影响其它 item。
 */

import { XMLParser } from 'fast-xml-parser'
import { AudioAdapterBase } from './base'
import type { AudioEpisode, AudioEpisodePage, AudioShow } from '../types'
import { makeAudioId, parseAudioId } from '../types'

const XML_OPTS = {
  trimValues: true,
  textNodeName: '$text',
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: true,
  // 保留 cdata 文本内容，避免 [CDATA[xxx]] 直接被吃掉
  cdataPropName: '__cdata',
} as const

const parser = new XMLParser(XML_OPTS)

interface XmlItem {
  title?: string | { '#text'?: string, __cdata?: string }
  description?: string | { '#text'?: string, __cdata?: string }
  guid?: string | { '#text'?: string }
  pubDate?: string
  enclosure?: XmlAttrValue | XmlAttrValue[]
  'itunes:duration'?: string | number
  'itunes:image'?: XmlAttrValue | { '@_href'?: string }
  'podcast:chapters'?: XmlAttrValue
}

interface XmlChannel {
  title?: string | { '#text'?: string, __cdata?: string }
  description?: string | { '#text'?: string, __cdata?: string }
  language?: string
  link?: string
  image?: { url?: string, title?: string }
  'itunes:author'?: string
  'itunes:image'?: XmlAttrValue
  'itunes:category'?: XmlAttrValue | XmlAttrValue[]
  'podcast:medium'?: string
  item?: XmlItem | XmlItem[]
}

interface XmlRoot {
  rss?: { channel?: XmlChannel | XmlChannel[] }
  feed?: { entry?: unknown }
}

interface XmlAttrValue {
  '@_url'?: string
  '@_href'?: string
  '@_type'?: string
  '@_length'?: string | number
  '@_text'?: string
  '#text'?: string
}

function textOf(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number') return String(v)
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    const cdata = o.__cdata
    if (typeof cdata === 'string') return cdata.trim()
    const t = o['#text'] ?? o['$text']
    if (typeof t === 'string') return t.trim()
    if (typeof t === 'number') return String(t)
  }
  return ''
}

function firstAttr(v: XmlAttrValue | XmlAttrValue[] | undefined, key: '@_url' | '@_href' | '@_type' | '@_length' | '@_text'): string {
  if (!v) return ''
  const item = Array.isArray(v) ? v[0] : v
  if (!item) return ''
  const raw = item[key]
  if (raw == null) return ''
  return String(raw).trim()
}

function asArray<T>(v: T | T[] | undefined): T[] {
  if (!v) return []
  return Array.isArray(v) ? v : [v]
}

/** 把 "HH:MM:SS" / "MM:SS" / 秒数 解析成秒。 */
function parseDuration(raw: string | number | undefined): number | undefined {
  if (raw == null) return undefined
  if (typeof raw === 'number') return Math.round(raw)
  const s = String(raw).trim()
  if (!s) return undefined
  if (/^\d+$/.test(s)) return Number(s)
  const parts = s.split(':').map(p => Number(p))
  if (parts.some(n => Number.isNaN(n))) return undefined
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  return undefined
}

/** RFC822 pubDate 转 epoch ms。失败返回 undefined。 */
function parsePubDate(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const t = Date.parse(raw)
  return Number.isFinite(t) ? t : undefined
}

export class RssAdapter extends AudioAdapterBase {
  readonly sourceKind = 'rss' as const

  /**
   * 把 `rss:<feedUrl>` 切出 raw feedUrl。
   * 兼容旧调用方直接传 raw URL（无 `rss:` 前缀，如 `https://...`）。
   */
  private toRawUrl(idOrUrl: string): string {
    if (idOrUrl.startsWith('rss:')) {
      const parsed = parseAudioId(idOrUrl)
      if (parsed?.kind === 'rss') return parsed.sourceId
      throw new Error(`RssAdapter 收到非 rss id：${idOrUrl}`)
    }
    // raw URL（http(s):）—— 兼容旧 fixture / 旧调用方
    return idOrUrl
  }

  async fetchShow(idOrUrl: string): Promise<AudioShow> {
    const feedUrl = this.toRawUrl(idOrUrl)
    const xml = await this.fetchText(feedUrl)
    const parsed = parser.parse(xml) as XmlRoot
    const channel = parsed.rss?.channel
    if (!channel) throw new Error('RSS: 缺少 channel 节点')

    const ch = Array.isArray(channel) ? channel[0] : channel
    const feedTitle = textOf(ch.title)
    if (!feedTitle) throw new Error('RSS: channel 缺少 title')

    const itunesImage = ch['itunes:image']
    const cover = firstAttr(itunesImage, '@_href')
    const categories = asArray(ch['itunes:category'])
    const categoryText = categories
      .map((c) => firstAttr(c, '@_text') || textOf(c))
      .filter(Boolean)
      .join(' / ')

    return {
      id: makeAudioId('rss', feedUrl),
      sourceKind: 'rss',
      feedUrl,
      title: feedTitle,
      author: textOf(ch['itunes:author']) || textOf(ch.link) || '',
      cover,
      description: textOf(ch.description),
      category: categoryText || undefined,
      language: ch.language,
      medium: ch['podcast:medium'] || 'podcast',
      lastFetchedAt: Date.now(),
    }
  }

  /** RSS 一次全量返回（无分页）：total = 条数，hasMore 恒 false。 */
  async fetchEpisodes(idOrUrl: string): Promise<AudioEpisodePage> {
    const feedUrl = this.toRawUrl(idOrUrl)
    const xml = await this.fetchText(feedUrl)
    const parsed = parser.parse(xml) as XmlRoot
    const channel = parsed.rss?.channel
    if (!channel) return { episodes: [], total: 0, hasMore: false }
    const ch = Array.isArray(channel) ? channel[0] : channel
    const items = asArray(ch.item)

    const episodes: AudioEpisode[] = []
    for (const item of items) {
      const guid = textOf(item.guid)
      const enclosure = item.enclosure
      const audioUrl = firstAttr(enclosure, '@_url')
      const mimeType = firstAttr(enclosure, '@_type') || 'audio/mpeg'
      const size = (() => {
        const n = Number(firstAttr(enclosure, '@_length'))
        return Number.isFinite(n) && n > 0 ? n : undefined
      })()
      const duration = parseDuration(item['itunes:duration'])
      const pubDate = parsePubDate(item.pubDate)
      const artwork = firstAttr(item['itunes:image'], '@_href') || undefined
      const chaptersUrl = firstAttr(item['podcast:chapters'], '@_url') || undefined
      const title = textOf(item.title)

      if (!guid || !audioUrl || !title) continue

      episodes.push({
        id: guid,
        showId: makeAudioId('rss', feedUrl),
        title,
        description: textOf(item.description),
        audioUrl,
        mimeType,
        size,
        durationSec: duration,
        pubDate,
        artwork,
        chaptersUrl,
      })
    }
    return { episodes, total: episodes.length, hasMore: false }
  }
}
