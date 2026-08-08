import type { IWallpaperProvider, WallpaperFetchOptions, WallpaperItem } from '../types'

export interface BingSearchProviderOptions {
  key: string
  name: string
  /** 搜索框 placeholder */
  searchHint?: string
  /** 搜索框初始值（如「坂井泉水」） */
  defaultKeyword?: string
  /** 关键词为空时的兜底关键词（必应不支持空查询） */
  fallbackKeyword?: string
  /** 默认请求条数（Bing 返回上限约 35，UI 展示上限 12） */
  count?: number
}

/**
 * 必应图片搜索 — 唯一「国内直连 + 任意人名/关键词 + 壁纸尺寸」三者兼备的搜索源。
 * 解析 cn.bing.com/images/async 返回的 HTML 中的 murl 原图直链。
 * 注意：Bing 该接口不返回 turl 缩略图字段，缩略图暂用原图 URL（建议 count 控制在 12）。
 */
export class BingSearchProvider implements IWallpaperProvider {
  readonly key: string
  readonly name: string
  readonly searchable = true
  readonly searchHint?: string
  readonly defaultKeyword?: string
  readonly refreshable = true

  private readonly fallbackKeyword: string
  private readonly count: number

  constructor(opts: BingSearchProviderOptions) {
    this.key = opts.key
    this.name = opts.name
    this.searchHint = opts.searchHint
    this.defaultKeyword = opts.defaultKeyword
    this.fallbackKeyword = opts.fallbackKeyword || '壁纸'
    this.count = opts.count ?? 24
  }

  async fetch(keyword?: string, opts: WallpaperFetchOptions = {}): Promise<WallpaperItem[]> {
    const q = (keyword || '').trim() || this.fallbackKeyword
    const max = opts.count ?? 12
    const res = await fetch(
      `https://cn.bing.com/images/async?q=${encodeURIComponent(q)}&first=0&count=${this.count}&qft=+filterui:imagesize-wallpaper&mmasync=1`,
      { referrerPolicy: 'no-referrer' },
    )
    if (!res.ok) throw new Error(`Bing 搜索返回 ${res.status}`)
    const html = await res.text()

    const urls: string[] = []
    const re = /murl&quot;:&quot;(.*?)&quot;/g
    let m: RegExpExecArray | null
    while ((m = re.exec(html)) && urls.length < max) {
      const raw = m[1].replace(/&amp;/g, '&').replace(/\\u0026/g, '&')
      const url = raw.replace(/^http:\/\//, 'https://')
      if (url.startsWith('https://') && !urls.includes(url)) urls.push(url)
    }
    if (urls.length === 0) throw new Error(`未搜索到「${q}」的图片`)
    return urls.map(url => ({ url, thumb: url, title: q, source: '必应搜索' }))
  }
}