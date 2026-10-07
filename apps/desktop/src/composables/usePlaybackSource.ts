import type { CmsPlayUrl } from '@zplayer/shared/video'
import { resolveMediaFromPlayPage, useSettingStore, useSource } from '@zplayer/shared/video'
import type { CachedEpisode } from '@zplayer/shared/video-cache'
import { deriveEpisodeKey, fileExists, m3u8LocalManifestPath, useVideoCacheStore } from '@zplayer/shared/video-cache'
// toFileUrl 是桌面专属（zplayer-cache:// 协议），不进 shared 缝
import { toFileUrl } from '@/utils/video-cache/fs-adapter'

const DIRECT_MEDIA_URL = /\.(?:m3u8|mpd|mp4|flv|mkv|webm)(?:[?#]|$)/i

export type PlaybackSourceKind = 'online' | 'cache'

export interface PlaybackSourceRequest {
  siteId: string
  videoId: string
  epIndex: number
  playFlag: string
  rawUrl: string
}

export interface PlaybackSourceResult {
  /** 观影室广播使用在线地址，房员不会被指向本机缓存。 */
  onlineUrl: string
  /** 当前设备实际播放地址；优先缓存命中时为 zplayer-cache:// URL。 */
  playbackUrl: string
  source: PlaybackSourceKind
}

export interface ParsedEpisodeUrl {
  name: string
  url: string
}

export function parseEpisodeUrl(raw: string, index = 0): ParsedEpisodeUrl {
  const separatorIndex = raw.indexOf('$')
  const fallbackName = `第${index + 1}集`
  if (separatorIndex < 0) {
    return { name: fallbackName, url: raw }
  }
  return {
    name: raw.slice(0, separatorIndex) || fallbackName,
    url: raw.slice(separatorIndex + 1),
  }
}

interface PlaybackAdapterLike {
  capabilities: { playUrl: boolean }
  getPlayUrl?(playFlag: string, playUrl: string): Promise<CmsPlayUrl[]>
}

export interface PlaybackSourceDeps {
  getAdapter(siteId: string): PlaybackAdapterLike | null
  preferCache: boolean
  lookupCache(siteId: string, videoId: string, epKey: string): CachedEpisode | undefined
  touchCache(siteId: string, videoId: string, epKey: string): void
  cacheFileExists(path: string): Promise<boolean>
}

export async function resolvePlaybackSource(
  request: PlaybackSourceRequest,
  deps: PlaybackSourceDeps,
): Promise<PlaybackSourceResult> {
  if (deps.preferCache) {
    const cached = await resolveLocalCache(request, deps)
    if (cached) return cached
  }

  let onlineUrl = request.rawUrl
  if (!DIRECT_MEDIA_URL.test(onlineUrl)) {
    const adapter = deps.getAdapter(request.siteId)
    if (!adapter?.capabilities.playUrl || !adapter.getPlayUrl) throw new Error('找不到可用播放源')

    const results = await adapter.getPlayUrl(request.playFlag, onlineUrl)
    onlineUrl = results.find(item => item.url)?.url || ''
    if (!onlineUrl) throw new Error('播放地址解析失败')
  }

  // 上游给「播放页」地址（无扩展名，jisu 系 CMS 常见，如 https://xx/play/abc 返回内嵌
  // index.m3u8 的 DPlayer 包装页）：抓页提取真实流地址；提取不到维持原地址，
  // createDPlayerLoader 会按 HLS 尝试，仍失败走端错误遮罩（可换源）
  if (!DIRECT_MEDIA_URL.test(onlineUrl)) {
    const resolved = await resolveMediaFromPlayPage(onlineUrl)
    if (resolved) onlineUrl = resolved
  }

  const playbackUrl = onlineUrl
  const source: PlaybackSourceKind = 'online'

  return { onlineUrl, playbackUrl, source }
}

async function resolveLocalCache(
  request: PlaybackSourceRequest,
  deps: PlaybackSourceDeps,
): Promise<PlaybackSourceResult | null> {
  const epKey = deriveEpisodeKey({
    epIndex: request.epIndex,
    playFlag: request.playFlag,
  })
  const entry = deps.lookupCache(request.siteId, request.videoId, epKey)
  if (!entry || entry.type !== 'm3u8' || !(entry.status === 'completed' || entry.status === 'partial')) {
    return null
  }

  const manifestPath = m3u8LocalManifestPath(
    entry.videoName,
    entry.videoId,
    entry.epIndex,
    entry.epName,
  )
  if (!await deps.cacheFileExists(manifestPath)) return null

  // entry.playUrl 是下载前解析出的真实直链；即使当前离线，本地 manifest 仍可直接播放。
  const onlineUrl = entry.playUrl || request.rawUrl
  deps.touchCache(request.siteId, request.videoId, epKey)
  return {
    onlineUrl,
    playbackUrl: toFileUrl(manifestPath),
    source: 'cache',
  }
}

export function usePlaybackSourceResolver() {
  const { getAdapter } = useSource()
  const settingStore = useSettingStore()
  const cacheStore = useVideoCacheStore()

  return (request: PlaybackSourceRequest) => resolvePlaybackSource(request, {
    getAdapter: siteId => getAdapter(siteId),
    preferCache: settingStore.preferCache,
    lookupCache: (siteId, videoId, epKey) => cacheStore.lookup(siteId, videoId, epKey),
    touchCache: (siteId, videoId, epKey) => cacheStore.touchAccess(siteId, videoId, epKey),
    cacheFileExists: fileExists,
  })
}
