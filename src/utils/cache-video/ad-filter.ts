/**
 * 缓存下载用的广告过滤:对 m3u8 文本应用 stripM3u8Ads(仅 ad-CDN 生效)。
 *
 * 下载场景的 rewriteUri 是 identity(段 URI 原样保留,parseM3U8 后续用 baseUrl 解析相对路径)。
 * 详见 docs/superpowers/plans/2026-07-27-cache-ad-filter.md。
 */
import { stripM3u8Ads } from '@/utils/m3u8-ad-strip'

/** 从 URL 提取 hostname。用正则避免 APP 老 webview 缺 URL 全局。失败返回空串。 */
function extractHostname(url: string): string {
  const m = url.match(/^https?:\/\/([^/]+)/)
  return m ? m[1] : ''
}

/**
 * 过滤 m3u8 文本里的广告段(feifei/ffzy 系 CDN 才过滤,其它源原样返回)。
 * - 非 ad-CDN / hostname 提取失败 → 原样返回(安全降级,不影响下载)
 * - ad-CDN → stripM3u8Ads 移除时长模式匹配的广告段
 */
export function filterAdsFromM3u8(text: string, playUrl: string): string {
  const hostname = extractHostname(playUrl)
  if (!hostname) return text
  return stripM3u8Ads(text, {
    baseUrl: playUrl,
    hostname,
    rewriteUri: (line: string) => line,
    logTag: 'cache ad-strip',
  })
}
