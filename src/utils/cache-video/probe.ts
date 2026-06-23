/**
 * URL 类型探测 —— 用 HEAD 请求 Content-Type 判定 m3u8 / html / unsupported。
 *
 * 仅 APP-PLUS 端能真正发起 HEAD（H5/小程序无 plus.net）。非 APP 端导出仍可调用，
 * 但 headContentType 直接返回 undefined，detectCacheType 只能依赖 URL 扩展名
 * 或调用方传入的 contentType。
 */

// #ifdef APP-PLUS
declare const plus: any
// #endif

export type DetectedType = 'm3u8' | 'html' | 'unsupported'

export async function headContentType(url: string): Promise<string | undefined> {
  // #ifdef APP-PLUS
  return new Promise<string | undefined>((resolve) => {
    const xhr = new plus.net.XMLHttpRequest()
    xhr.open('HEAD', url, true)
    xhr.onreadystatechange = () => {
      if (xhr.readyState === 4) {
        resolve(xhr.getResponseHeader('Content-Type') || undefined)
      }
    }
    xhr.onerror = () => resolve(undefined)
    xhr.send()
  })
  // #endif
  // 非 APP 端：无法探测,返回 undefined 让 detectCacheType 走 "unsupported"
  // eslint-disable-next-line no-unreachable
  return undefined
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