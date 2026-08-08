import type { IWallpaperProvider, WallpaperFetchOptions, WallpaperItem } from '../types'

/**
 * dmoe.cc 随机二次元 — 单张 JSON 接口（imgurl 字段），按 count 并发拉取。
 * 仅随机，不支持关键词搜索；作为 acg 分类的补充源。
 */
export class DmoeProvider implements IWallpaperProvider {
  readonly key = 'dmoe'
  readonly name = '随机二次元'
  readonly searchable = false
  readonly refreshable = true

  async fetch(_keyword?: string, opts: WallpaperFetchOptions = {}): Promise<WallpaperItem[]> {
    const count = opts.count ?? 6
    const tasks = Array.from({ length: count }, () => this.fetchOne())
    const results = await Promise.allSettled(tasks)
    const list: WallpaperItem[] = []
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) list.push(r.value)
    }
    return list
  }

  private async fetchOne(): Promise<WallpaperItem | null> {
    const res = await fetch('https://www.dmoe.cc/random.php?return=json', { referrerPolicy: 'no-referrer' })
    if (!res.ok) return null
    const data = await res.json()
    if (!data.imgurl) return null
    return { url: data.imgurl, thumb: data.imgurl, title: 'ACG', source: 'dmoe' }
  }
}