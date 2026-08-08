import type { IWallpaperProvider, WallpaperFetchOptions, WallpaperItem } from '../types'

/**
 * imgapi.cn 美女写真 — 直出图片接口：同一 URL 每次请求返回随机图片。
 * 仅随机，不支持关键词搜索（so= 参数无文档佐证）；关键词搜索由 BeautyProvider 交给必应。
 */
export class ImgapiProvider implements IWallpaperProvider {
  readonly key = 'imgapi'
  readonly name = '美女写真'
  readonly searchable = false
  readonly refreshable = true

  async fetch(_keyword?: string, opts: WallpaperFetchOptions = {}): Promise<WallpaperItem[]> {
    return Array.from({ length: opts.count ?? 12 }, () => {
      const id = Math.random().toString(36).slice(2, 10)
      const url = `https://imgapi.cn/api.php?zd=meinv&so=meinv&_=${id}`
      return { url, thumb: url, title: '美女', source: 'imgapi' }
    })
  }
}