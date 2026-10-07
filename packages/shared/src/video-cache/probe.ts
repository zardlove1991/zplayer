/**
 * URL 类型探测 —— 用 HEAD 请求 Content-Type 判定 m3u8 / html / unsupported（C11 收编）。
 *
 * detectCacheType 纯逻辑两端逐字相同；headContentType 平台差异走 httpIo 注入
 * （desktop 渲染层完整 Chromium fetch HEAD / mobile plus.net.XMLHttpRequest，
 * H5 端 plus 不存在返回 undefined 走 unsupported）。
 */
import { getVideoCachePlatform } from './platform'

export type DetectedType = 'm3u8' | 'html' | 'unsupported'

export async function headContentType(url: string): Promise<string | undefined> {
  return getVideoCachePlatform().httpIo.headContentType(url)
}

export async function detectCacheType(playUrl: string, contentType?: string): Promise<DetectedType> {
  // 扩展名快速路径
  if (/\.m3u8(\?.*)?$/i.test(playUrl)) return 'm3u8'
  if (/\.html?(\?.*)?$/i.test(playUrl)) return 'html'

  if (contentType) {
    if (contentType.includes('application/vnd.apple.mpegurl')) return 'm3u8'
    if (contentType.startsWith('text/html')) return 'html'
    return 'unsupported'
  }

  // HEAD 探测
  const ct = await headContentType(playUrl)
  if (!ct) return 'unsupported'
  if (ct.includes('application/vnd.apple.mpegurl')) return 'm3u8'
  if (ct.startsWith('text/html')) return 'html'
  return 'unsupported'
}
