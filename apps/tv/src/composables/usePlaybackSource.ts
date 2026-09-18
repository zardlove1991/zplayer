// apps/tv/src/composables/usePlaybackSource.ts
// 从 desktop 同名 composable 裁剪的 TV 版：只保留「在线解析」路径
// （desktop 的本地缓存命中分支依赖 zplayer-cache:* Electron IPC，TV MVP 无缓存体系）。
import type { CmsPlayUrl } from '@zplayer/shared/video'
import { resolveMediaFromPlayPage, useSource } from '@zplayer/shared/video'
import { proxyUrl } from '@/api/http'

const DIRECT_MEDIA_URL = /\.(?:m3u8|mpd|mp4|flv|mkv|webm)(?:[?#]|$)/i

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

export interface PlaybackSourceRequest {
  siteId: string
  videoId: string
  epIndex: number
  playFlag: string
  rawUrl: string
}

export interface PlaybackSourceResult {
  onlineUrl: string
  playbackUrl: string
}

/**
 * 解析真实播放地址：URL 已是直链媒体（.m3u8/.mp4 等）直接用，
 * 否则走当前站点 adapter 的 getPlayUrl（CMS 动态解析）。
 */
export function usePlaybackSourceResolver() {
  const { getAdapter } = useSource()

  return async (request: PlaybackSourceRequest): Promise<PlaybackSourceResult> => {
    let onlineUrl = request.rawUrl
    if (!DIRECT_MEDIA_URL.test(onlineUrl)) {
      const adapter = getAdapter(request.siteId)
      if (!adapter?.capabilities.playUrl || !adapter.getPlayUrl) throw new Error('找不到可用播放源')
      const results = await adapter.getPlayUrl(request.playFlag, onlineUrl)
      onlineUrl = results.find(item => item.url)?.url || ''
      if (!onlineUrl) throw new Error('播放地址解析失败')
    }
    // 上游给「播放页」地址（无扩展名，jisu 系 CMS 常见）：抓页提取真实流地址。
    // TV dev 的页面抓取也走 /__proxy/（浏览器 CORS），Capacitor 原生态 proxyUrl 原样返回
    if (!DIRECT_MEDIA_URL.test(onlineUrl)) {
      const resolved = await resolveMediaFromPlayPage(onlineUrl, {
        fetchImpl: (url, init) => fetch(proxyUrl(url), init),
      })
      if (resolved) onlineUrl = resolved
    }
    return { onlineUrl, playbackUrl: onlineUrl }
  }
}
