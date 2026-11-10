// 媒体资源桥 URL 构造（P3，Tauri 等 forceNetworkBridge 壳）：把 http(s) 媒体 URL
// 改写到 zplayerstream 协议，Rust reqwest 代取（Range 透传 + 按 host-policy 注入
// Referer/UA）。策略单一事实源 = host-policy（Rust 侧经查询参数拿到，不建第二份表）。
// 非法输入原样返回（Rust 侧 validate 再拦一层）。
import { matchHeaderPolicy } from './host-policy.js'

/** Tauri Windows 形态的自定义协议 origin（macOS 的 scheme 形态为登记欠账）。 */
export const STREAM_PROXY_ORIGIN = 'http://zplayerstream.localhost'

/** 缓存媒体协议 origin（P4 videoCache 桥，cache_protocol.rs 服务面）。 */
export const CACHE_PROXY_ORIGIN = 'http://zplayercache.localhost'

export function buildStreamProxyUrl(url: string): string {
  // 幂等守卫：已是代理 URL 或内部协议（缓存媒体）直接原样返回（loader 链上多处改写，
  // 二次包会自代理死循环）。审核 P1 抓到：缓存 URL（zplayercache.localhost）此前被
  // 当外部 http(s) 改写到 stream 协议——reqwest 解析不了 WebView2 虚拟 host → 502
  // → Tauri 离线播放死。
  if (url.startsWith(STREAM_PROXY_ORIGIN) || url.startsWith(CACHE_PROXY_ORIGIN)) return url
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return url
    const row = matchHeaderPolicy(url, parsed.hostname)
    const referer = row?.referer ?? `${parsed.protocol}//${parsed.host}/`
    const q = new URLSearchParams({ u: url, r: referer })
    if (row?.ua) q.set('a', row.ua)
    return `${STREAM_PROXY_ORIGIN}/?${q.toString()}`
  } catch {
    return url
  }
}
