import { ref } from 'vue'
import type { Channel } from '../types'
import { http } from '../../core'
import { detectIptvFormat, parseM3uSource, parseTxtSource } from '../iptvParser'
import { useChannelStore } from '../stores/channel'
import { useEpgStore } from '../stores/epg'
import { useIptvStore } from '../stores/iptv'

export interface LiveSourceSyncResult {
  ok: boolean
  channels: Channel[]
  epgUrl?: string
  error?: string
}

const inflightSyncs = new Map<string, Promise<LiveSourceSyncResult>>()
const syncingSourceIds = ref<ReadonlySet<string>>(new Set())

/**
 * 直播源同步（desktop / mobile 共用）。
 *
 * 失败或解析结果为空时不覆盖旧频道，避免一次网络抖动把本地可用数据清空。
 * 同一个 sourceId 的并发请求会复用同一个 Promise，页面手动刷新与后台
 * stale 刷新同时触发时不会重复请求。
 */
export function useLiveSourceSync() {
  const iptvStore = useIptvStore()
  const channelStore = useChannelStore()
  const epgStore = useEpgStore()
  function beginSync(sourceId: string) {
    syncingSourceIds.value = new Set(syncingSourceIds.value).add(sourceId)
  }

  function endSync(sourceId: string) {
    const next = new Set(syncingSourceIds.value)
    next.delete(sourceId)
    syncingSourceIds.value = next
  }

  async function runSync(sourceId: string): Promise<LiveSourceSyncResult> {
    const source = iptvStore.sources.find(item => item.id === sourceId)
    if (!source?.url) {
      return { ok: false, channels: [], error: '直播源不存在或地址为空' }
    }
    const sourceUrl = source.url

    try {
      const resp = await http<string>({ url: sourceUrl, timeout: 20_000 })
      if (resp.statusCode < 200 || resp.statusCode >= 300) {
        throw new Error(`HTTP ${resp.statusCode}`)
      }

      let channels: Channel[]
      let epgUrl: string | undefined
      if (detectIptvFormat(resp.data) === 'm3u') {
        const parsed = parseM3uSource(resp.data, source.id)
        channels = parsed.channels
        epgUrl = parsed.epgUrl
      }
      else {
        channels = parseTxtSource(resp.data, source.id)
      }

      if (!channels.length) {
        return { ok: false, channels, epgUrl, error: '频道列表为空或格式无法解析' }
      }

      const currentSource = iptvStore.sources.find(item => item.id === source.id)
      if (!currentSource) {
        return { ok: false, channels: [], error: '直播源已删除' }
      }
      if (currentSource.url !== sourceUrl) {
        return { ok: false, channels: [], error: '直播源地址已变更' }
      }

      channelStore.setChannels([
        ...channelStore.channels.filter(channel => channel.iptvSourceId !== source.id),
        ...channels,
      ])
      iptvStore.updateSource(source.id, { lastSyncAt: Date.now(), epgUrl })

      if (source.id === iptvStore.currentSourceId && epgUrl) {
        void epgStore.ensureLoaded(epgUrl)
      }
      else if (source.id === iptvStore.currentSourceId && epgStore.currentEpgUrl) {
        epgStore.clear()
      }

      return { ok: true, channels, epgUrl }
    }
    catch (error) {
      return {
        ok: false,
        channels: [],
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  function syncSource(sourceId: string): Promise<LiveSourceSyncResult> {
    const existing = inflightSyncs.get(sourceId)
    if (existing) return existing

    beginSync(sourceId)
    const task = runSync(sourceId).finally(() => {
      inflightSyncs.delete(sourceId)
      endSync(sourceId)
    })
    inflightSyncs.set(sourceId, task)
    return task
  }

  function whenSourceSynced(sourceId: string): Promise<LiveSourceSyncResult | null> {
    return inflightSyncs.get(sourceId) ?? Promise.resolve(null)
  }

  return { syncSource, whenSourceSynced, syncingSourceIds }
}
