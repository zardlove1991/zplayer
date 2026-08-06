/**
 * URL 类型探测 —— 用 HEAD 请求 Content-Type 判定 m3u8 / html / unsupported。
 * 桌面端渲染层有完整 Chromium fetch，直接 HEAD 即可。
 */

export type DetectedType = 'm3u8' | 'html' | 'unsupported'

export async function headContentType(url: string): Promise<string | undefined> {
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      referrerPolicy: 'no-referrer',
    })
    return res.headers.get('content-type') || undefined
  }
  catch {
    return undefined
  }
}

export async function detectCacheType(playUrl: string, contentType?: string): Promise<DetectedType> {
  if (/\.m3u8(\?.*)?$/i.test(playUrl)) return 'm3u8'
  if (/\.html?(\?.*)?$/i.test(playUrl)) return 'html'

  if (contentType) {
    if (contentType.includes('application/vnd.apple.mpegurl')) return 'm3u8'
    if (contentType.startsWith('text/html')) return 'html'
    return 'unsupported'
  }

  const ct = await headContentType(playUrl)
  if (!ct) return 'unsupported'
  if (ct.includes('application/vnd.apple.mpegurl')) return 'm3u8'
  if (ct.startsWith('text/html')) return 'html'
  return 'unsupported'
}

