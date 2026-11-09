// apps/desktop/src/subtitle/providers/assrt.ts
// 射手网（ASSRT）API：/v1/sub/search 搜索 → /v1/sub/detail 拿文件直链（zip 或裸字幕）。
// UA 敏感性已 curl 实测：无/有 Chrome UA 均返回业务 JSON（{"status":20001,"errmsg":"invalid token"}），
// 无 CF 拦截，直连安全。

import { http } from '@zplayer/shared/core'
import type { SubtitleFile, SubtitleItem, SubtitleProvider, SubtitleQuery } from './types'
import { httpErrorMessage, NegativeCache } from './types'
import { bytesToFiles } from './zip'
import type { Transport } from './opensubtitles'

const API_BASE = 'https://api.assrt.net'

export interface AssrtOptions {
  getToken: () => string
  transport: Transport
}

export function createAssrtProvider(opts: AssrtOptions): SubtitleProvider & { negativeCache: NegativeCache } {
  const negativeCache = new NegativeCache()

  async function request(path: string, params: Record<string, string>, signal?: AbortSignal) {
    const token = opts.getToken().trim()
    if (!token) throw new Error('ASSRT：未配置 token')
    const p = new URLSearchParams({ token, ...params })
    const res = await opts.transport({
      url: `${API_BASE}${path}?${p.toString()}`,
      method: 'GET',
      timeout: 15000,
    })
    void signal
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(httpErrorMessage(res.statusCode, 'ASSRT'))
    }
    const body = res.data
    // ASSRT 业务错误形态：{"status":20001,"errmsg":"invalid token"}
    if (body && typeof body.status === 'number' && body.status !== 0) {
      throw new Error(`ASSRT：${body.errmsg || `业务错误 ${body.status}`}`)
    }
    return body
  }

  return {
    id: 'assrt',
    label: '射手网 ASSRT',
    requiresKey: true,
    isConfigured: () => opts.getToken().trim() !== '',
    negativeCache,

    async search(query: SubtitleQuery, signal?: AbortSignal): Promise<SubtitleItem[]> {
      const q = query.title
      const cacheKey = `assrt:${q}`
      if (negativeCache.has(cacheKey)) return []

      const body = await request('/v1/sub/search', { q }, signal)
      // 实测（2026-09-12，真 token）：搜索/详情的列表字段都是 sub.subs（不是 subtitles）；
      // 保留 subtitles 兜底读旧文档形态
      const list: any[] = Array.isArray(body?.sub?.subs)
        ? body.sub.subs
        : Array.isArray(body?.sub?.subtitles) ? body.sub.subtitles : []
      if (list.length === 0) {
        negativeCache.add(cacheKey)
        return []
      }
      return list.slice(0, 30).map((entry): SubtitleItem => ({
        providerId: 'assrt',
        remoteId: String(entry.id ?? ''),
        name: entry.native_name || entry.videoname || entry.name || `字幕 ${entry.id}`,
        language: entry.lang?.desc || entry.lang?.lang || 'zh',
        format: 'srt', // 实际多为 zip，下载后按字节嗅探
        downloads: typeof entry.down_count === 'number' ? entry.down_count : undefined,
      })).filter(it => it.remoteId !== '')
    },

    async download(item: SubtitleItem, signal?: AbortSignal): Promise<SubtitleFile[]> {
      const body = await request('/v1/sub/detail', { id: item.remoteId }, signal)
      // 实测形状：sub.subs[0].url = 直接下载直链（zip）；旧文档的 file[] 数组做兼容兜底
      const first = Array.isArray(body?.sub?.subs) ? body.sub.subs[0] : undefined
      const directUrl: string = first?.url ?? ''
      const legacyFiles: any[] = Array.isArray(first?.file) ? first.file : (first?.file ? [first.file] : [])
      const targets: Array<{ url: string, fname: string }> = []
      if (directUrl) targets.push({ url: directUrl, fname: first?.filename || item.name })
      for (const f of legacyFiles) {
        if (f?.url) targets.push({ url: f.url, fname: f.fname || item.name })
      }
      if (targets.length === 0) throw new Error('ASSRT：详情响应没有可下载文件')

      const out: SubtitleFile[] = []
      for (const t of targets) {
        // shared http()：Tauri forceNetworkBridge 自动分流 Rust 桥（裸 fetch 无 ACAO 必
        // CORS——P4 审核 P1）；arraybuffer 通道字节不碎，Electron 渲染层 fetch 语义不变
        const resp = await http<Uint8Array>({ url: t.url, responseType: 'arraybuffer', timeout: 60000 })
        if (resp.statusCode >= 400) throw new Error(httpErrorMessage(resp.statusCode, 'ASSRT'))
        out.push(...bytesToFiles(t.fname, resp.data as Uint8Array))
      }
      if (out.length === 0) throw new Error('ASSRT：未解析出可用字幕文件')
      return out
    },
  }
}
