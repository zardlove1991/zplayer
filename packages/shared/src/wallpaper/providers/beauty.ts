import type { IWallpaperProvider, WallpaperFetchOptions, WallpaperItem } from '../types'
import { BingSearchProvider } from './bing-search'
import { ImgapiProvider } from './imgapi'

/**
 * 美女写真 — 关键词搜索 + 随机兜底。
 * - 输入人名/关键词（如「迪丽热巴」「林志玲」）→ 必应图片搜索（壁纸尺寸）
 * - 关键词为空 → imgapi.cn 随机写真（保持原有行为）
 */
export class BeautyProvider implements IWallpaperProvider {
  readonly key = 'beauty'
  readonly name = '美女写真'
  readonly searchable = true
  readonly searchHint = '输入人名 / 关键词，如：迪丽热巴、林志玲'
  readonly refreshable = true

  private readonly bing = new BingSearchProvider({
    key: 'beauty-bing',
    name: '美女写真',
    fallbackKeyword: '美女写真',
  })
  private readonly imgapi = new ImgapiProvider()

  async fetch(keyword?: string, opts: WallpaperFetchOptions = {}): Promise<WallpaperItem[]> {
    if ((keyword || '').trim()) return this.bing.fetch(keyword, opts)
    return this.imgapi.fetch('', opts)
  }
}