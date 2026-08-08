import type { IWallpaperProvider, WallpaperFetchOptions, WallpaperItem } from '../types'
import { wallpaperPresets } from '../presets'

/** 风景精选 — 静态预设列表（Picsum 固定 ID），不支持刷新。 */
export class PicsumProvider implements IWallpaperProvider {
  readonly key = 'scenery'
  readonly name = '风景精选'
  readonly searchable = false
  readonly refreshable = false

  async fetch(_keyword?: string, _opts: WallpaperFetchOptions = {}): Promise<WallpaperItem[]> {
    return wallpaperPresets.map(p => ({ url: p.url, thumb: p.thumb, title: p.name, source: 'Picsum' }))
  }
}