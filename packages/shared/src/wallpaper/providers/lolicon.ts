import type { IWallpaperProvider, WallpaperFetchOptions, WallpaperItem } from '../types'

export interface LoliconProviderOptions {
  key: string
  name: string
  /** 固定 tag（如 Cosplay），与 keyword 可同时生效 */
  tag?: string
  searchable?: boolean
  searchHint?: string
}

/**
 * Lolicon API v2 — 二次元 / Cosplay 图源。
 * 支持 keyword（作品/角色名）与 tag（分类）参数；关键词不命中时返回空列表。
 */
export class LoliconProvider implements IWallpaperProvider {
  readonly key: string
  readonly name: string
  readonly searchable: boolean
  readonly searchHint?: string
  readonly refreshable = true

  private readonly tag?: string

  constructor(opts: LoliconProviderOptions) {
    this.key = opts.key
    this.name = opts.name
    this.tag = opts.tag
    this.searchable = opts.searchable ?? false
    this.searchHint = opts.searchHint
  }

  async fetch(keyword?: string, opts: WallpaperFetchOptions = {}): Promise<WallpaperItem[]> {
    const params = new URLSearchParams({ r18: '0', num: String(opts.count ?? 12), size: 'original' })
    const kw = (keyword || '').trim()
    if (kw) params.set('keyword', kw)
    if (this.tag) params.set('tag', this.tag)

    // Referer 在 electron/main.js onBeforeSendHeaders 统一删除；no-referrer 作为渲染层双保险
    const res = await fetch(`https://api.lolicon.app/setu/v2?${params.toString()}`, { referrerPolicy: 'no-referrer' })
    if (!res.ok) throw new Error(`Lolicon API 返回 ${res.status}`)
    const data = await res.json()
    if (data.error) throw new Error(data.error)
    if (!data.data || data.data.length === 0) throw new Error('暂无符合条件的图片')
    return data.data.map((item: any) => ({
      url: item.urls.original || item.urls.regular,
      thumb: item.urls.regular || item.urls.original,
      title: item.title || this.name,
      resolution: item.width && item.height ? `${item.width}x${item.height}` : undefined,
      source: 'Lolicon',
    }))
  }
}