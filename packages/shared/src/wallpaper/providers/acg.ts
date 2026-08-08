import type { IWallpaperProvider, WallpaperFetchOptions, WallpaperItem } from '../types'
import { DmoeProvider } from './dmoe'
import { LoliconProvider } from './lolicon'

/**
 * 二次元 — Lolicon 主力（支持 keyword）+ dmoe.cc 随机补充，合并去重。
 */
export class AcgProvider implements IWallpaperProvider {
  readonly key = 'acg'
  readonly name = '二次元'
  readonly searchable = true
  readonly searchHint = '输入作品 / 角色名，如：初音未来'
  readonly refreshable = true

  private readonly lolicon = new LoliconProvider({ key: 'acg-lolicon', name: '二次元' })
  private readonly dmoe = new DmoeProvider()

  async fetch(keyword?: string, opts: WallpaperFetchOptions = {}): Promise<WallpaperItem[]> {
    const count = opts.count ?? 12
    const results = await Promise.allSettled([
      this.lolicon.fetch(keyword, { count }),
      this.dmoe.fetch(keyword, { count: 6 }),
    ])
    let list: WallpaperItem[] = []
    for (const r of results) {
      if (r.status === 'fulfilled') list.push(...r.value)
    }
    const seen = new Set<string>()
    list = list.filter(wp => {
      if (seen.has(wp.url)) return false
      seen.add(wp.url)
      return true
    })
    return list.slice(0, count)
  }
}