/**
 * 播放器剧集列表传递（页面间直通,非持久化）。
 *
 * 背景:剧集 urls 走路由 query 传输,几百集的长剧 JSON encode 后超出各端 URL 长度限制,
 * player 页 JSON.parse 失败列表为空(2026-09 审计 4.8)。改为调用方 set → player onLoad
 * take 的直通通道;query 里的 urls 参数保留兼容(旧缓存路径),player 优先取 handoff。
 *
 * TTL 防残留:set 后若导航失败,残留值可能被下一次「只传 id」的进入路径错误消费,
 * 5 秒未消费即作废。
 */

let handoff: { urls: string[], at: number } | null = null
const HANDOFF_TTL_MS = 5000

export function handoffPlayUrls(urls: string[]): void {
  handoff = { urls, at: Date.now() }
}

/** player 页 onLoad 消费。超时或未设置返回 null。 */
export function takeHandoffPlayUrls(): string[] | null {
  const h = handoff
  handoff = null
  if (!h || Date.now() - h.at > HANDOFF_TTL_MS) return null
  return h.urls
}
