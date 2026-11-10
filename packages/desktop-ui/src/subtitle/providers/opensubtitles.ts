// apps/desktop/src/subtitle/providers/opensubtitles.ts
// OpenSubtitles REST v1（REST API key；用户级 token 不使用）。UA 敏感性已 curl 实测：
// curl 无/有 Chrome UA 均 403（TLS 指纹被 CF 判定）——Electron 渲染层真 Chromium 直连
// 大概率可过，仍不可过时错误面会给出 403 语义（key 无效或网络环境不支持）。

import { http } from '@zplayer/shared/core'
import { httpErrorMessage, NegativeCache, type SubtitleFile, type SubtitleItem, type SubtitleProvider, type SubtitleQuery } from './types'
import { bytesToFiles } from './zip'

const API_BASE = 'https://api.opensubtitles.com/api/v1'

/** transport 可注入（单测不触网）；生产走 useHttpClient 的 request（JSON 形态） */
export type Transport = (options: {
  url: string
  method?: string
  headers?: Record<string, string>
  data?: any
  timeout?: number
}) => Promise<{ data: any, statusCode: number }>

/** 二进制直链下载：走 shared http()（arraybuffer 通道字节不碎；P4 审核 P1：裸 fetch
 *  在 Tauri forceNetworkBridge 壳必 CORS——Rust 桥自动分流，Electron 渲染层 fetch 语义不变） */
export async function downloadBinary(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  const resp = await http<Uint8Array>({ url, responseType: 'arraybuffer', timeout: 60000 })
  if (resp.statusCode >= 400) throw new Error(httpErrorMessage(resp.statusCode, 'OpenSubtitles'))
  return resp.data as Uint8Array
}

export interface OpensubtitlesOptions {
  getApiKey: () => string
  transport: Transport
}

export function createOpensubtitlesProvider(opts: OpensubtitlesOptions): SubtitleProvider & { negativeCache: NegativeCache } {
  const negativeCache = new NegativeCache()

  async function request(path: string, init: { method?: string, data?: any } = {}, signal?: AbortSignal) {
    const apiKey = opts.getApiKey().trim()
    if (!apiKey) throw new Error('OpenSubtitles：未配置 API key')
    const res = await opts.transport({
      url: `${API_BASE}${path}`,
      method: init.method || 'GET',
      headers: { Accept: 'application/json', 'Api-Key': apiKey },
      data: init.data,
      timeout: 15000,
    })
    void signal
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(httpErrorMessage(res.statusCode, 'OpenSubtitles'))
    }
    return res
  }

  return {
    id: 'opensubtitles',
    label: 'OpenSubtitles',
    requiresKey: true,
    isConfigured: () => opts.getApiKey().trim() !== '',
    negativeCache,

    async search(query: SubtitleQuery, signal?: AbortSignal): Promise<SubtitleItem[]> {
      const p = new URLSearchParams()
      p.set('query', query.title)
      if (query.season !== undefined) p.set('season_number', String(query.season))
      if (query.episode !== undefined) p.set('episode_number', String(query.episode))
      if (query.languages.length) p.set('languages', query.languages.join(','))
      const cacheKey = `os:${p.toString()}`
      if (negativeCache.has(cacheKey)) return []

      const res = await request(`/subtitles?${p.toString()}`, {}, signal)
      const list: any[] = Array.isArray(res.data?.data) ? res.data.data : []
      if (list.length === 0) {
        negativeCache.add(cacheKey)
        return []
      }
      const items: SubtitleItem[] = []
      for (const entry of list) {
        const attrs = entry?.attributes ?? {}
        for (const f of attrs.files ?? []) {
          if (f?.file_id === undefined || f.file_id === null) continue
          items.push({
            providerId: 'opensubtitles',
            remoteId: String(f.file_id),
            name: attrs.release || f.file_name || `file ${f.file_id}`,
            language: attrs.language || '',
            format: 'srt',
            downloads: attrs.download_count,
            score: attrs.ratings,
          })
        }
      }
      return items.slice(0, 30)
    },

    async download(item: SubtitleItem, signal?: AbortSignal): Promise<SubtitleFile[]> {
      const dl = await request('/download', { method: 'POST', data: { file_id: Number(item.remoteId) } }, signal)
      const link: string = dl.data?.link ?? ''
      if (!link) throw new Error('OpenSubtitles：下载响应缺少直链')
      const bytes = await downloadBinary(link, signal)
      return bytesToFiles(item.name, bytes)
    },
  }
}
