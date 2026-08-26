/**
 * Apple Podcasts iTunes Search / Lookup adapter —— 仅用于节目发现，不持久化订阅。
 *
 * 官方文档：https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/
 *
 * 端点：
 * - search:  https://itunes.apple.com/search?media=podcast&entity=podcast&term=...&country=...
 * - lookup:  https://itunes.apple.com/lookup?id=<collectionId>&entity=podcast
 *
 * 限流：约 20 次/分钟（官方文档明示）。adapter 内做滑动窗口 + 30s 缓存，
 *       避免单页重复搜索触发限流。
 *
 * 字段映射：collectionId → id，collectionName → title，artistName → author，
 *           feedUrl → feedUrl（关键，决定能否订阅）。
 */

import { AudioAdapterBase } from './base'
import type { AudioShow, ITunesDiscovery } from '../types'

interface ITunesSearchItem {
  wrapperType?: string
  kind?: string
  collectionId?: number
  collectionName?: string
  trackName?: string
  artistName?: string
  trackId?: number
  feedUrl?: string
  artworkUrl60?: string
  artworkUrl100?: string
  artworkUrl600?: string
  primaryGenreName?: string
  country?: string
  releaseDate?: string
}

interface ITunesResponse {
  resultCount: number
  results: ITunesSearchItem[]
}

const RATE_WINDOW_MS = 60_000
const RATE_MAX_CALLS = 18 // 留点余量，避免踩官方阈值
const CACHE_TTL_MS = 30_000

interface CacheValue {
  at: number
  data: ITunesResponse
}

const callTimestamps: number[] = []
const responseCache = new Map<string, CacheValue>()

export function resetItunesDiscoveryStateForTests(): void {
  callTimestamps.length = 0
  responseCache.clear()
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function takeRateSlot(): Promise<void> {
  const now = Date.now()
  // 把窗口外的戳 pop 掉
  while (callTimestamps.length && now - callTimestamps[0] > RATE_WINDOW_MS) {
    callTimestamps.shift()
  }
  if (callTimestamps.length < RATE_MAX_CALLS) {
    callTimestamps.push(now)
    return
  }
  // 等待最旧一戳滑出窗口
  const oldest = callTimestamps[0]
  const sleep = oldest + RATE_WINDOW_MS - now + 50
  await wait(sleep)
  callTimestamps.shift()
  callTimestamps.push(Date.now())
}

function mapItem(item: ITunesSearchItem, fallbackFeedUrl = ''): AudioShow {
  const feedUrl = item.feedUrl || fallbackFeedUrl
  return {
    id: String(item.collectionId ?? item.trackId ?? feedUrl),
    sourceKind: 'itunes',
    feedUrl,
    title: item.collectionName || item.trackName || '未',
    author: item.artistName || '',
    cover: item.artworkUrl600 || item.artworkUrl100 || item.artworkUrl60 || '',
    description: undefined,
    category: item.primaryGenreName,
    language: item.country,
    medium: 'podcast',
    lastFetchedAt: Date.now(),
  }
}

export class ITunesDiscoveryAdapter extends AudioAdapterBase implements ITunesDiscovery {
  private async fetchJson(url: string): Promise<ITunesResponse> {
    const cached = responseCache.get(url)
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.data
    }
    await takeRateSlot()
    const text = await this.fetchText(url)
    let parsed: ITunesResponse
    try {
      parsed = JSON.parse(text) as ITunesResponse
    }
    catch (e: any) {
      throw new Error(`Apple Search 返回非 JSON: ${e.message}`)
    }
    responseCache.set(url, { at: Date.now(), data: parsed })
    return parsed
  }

  async searchPodcasts(keyword: string, country = 'CN'): Promise<AudioShow[]> {
    const kw = keyword.trim()
    if (!kw) return []
    const params = new URLSearchParams({
      media: 'podcast',
      entity: 'podcast',
      term: kw,
      country,
      limit: '20',
    })
    const url = `https://itunes.apple.com/search?${params.toString()}`
    const resp = await this.fetchJson(url)
    return resp.results
      .filter(r => r.kind === 'podcast' && r.feedUrl)
      .map(r => mapItem(r))
  }

  async lookupByCollectionId(collectionId: string, country = 'CN'): Promise<AudioShow> {
    const params = new URLSearchParams({
      id: collectionId,
      entity: 'podcast',
      country,
    })
    const url = `https://itunes.apple.com/lookup?${params.toString()}`
    const resp = await this.fetchJson(url)
    const found = resp.results.find(r => r.kind === 'podcast' && r.feedUrl)
    if (!found || !found.feedUrl) {
      throw new Error('Apple Lookup 未找到节目或缺少 feedUrl')
    }
    return mapItem(found)
  }
}
