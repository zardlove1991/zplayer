import type { IWallpaperProvider, WallpaperFetchOptions, WallpaperItem } from '../types'

/**
 * 必应每日 — cn.bing.com HPImageArchive 官方接口。
 * 非搜索源：每次返回当天（idx=0）最近 8 张官方壁纸。
 */
export class BingDailyProvider implements IWallpaperProvider {
  readonly key = 'bing'
  readonly name = '必应每日'
  readonly searchable = false
  readonly refreshable = true

  async fetch(_keyword?: string, opts: WallpaperFetchOptions = {}): Promise<WallpaperItem[]> {
    const n = Math.min(Math.max(opts.count ?? 8, 1), 8)
    const res = await fetch(
      `https://cn.bing.com/HPImageArchive.aspx?format=js&idx=0&n=${n}&mkt=zh-CN`,
      { referrerPolicy: 'no-referrer' },
    )
    if (!res.ok) throw new Error(`必应每日返回 ${res.status}`)
    const data = await res.json()
    const base = 'https://cn.bing.com'
    return (data.images || []).map((img: any) => ({
      title: (img.copyright || '').split('(')[0]?.trim() || img.title || '必应每日',
      url: base + img.url,
      // Bing 缩略图 URL 后缀格式：urlbase 不能用 &w=400&h=240（已废弃→404），
      // 必须用 _WIDTHxHEIGHT.jpg&rf=LaDigue_WIDTHxHEIGHT.jpg&pid=hp 格式
      thumb: `${base}${img.urlbase}_800x480.jpg&rf=LaDigue_800x480.jpg&pid=hp`,
      source: '必应每日',
    }))
  }
}