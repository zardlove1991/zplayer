/**
 * 小说书源健康检测 —— 纯函数工具层。
 *
 * 全部为纯函数：入参是 results 字典与目标 siteId，输出字符串 / boolean / 新字典。
 * 不依赖 Pinia / Vue / uni，便于独立测试。
 */

import type { NovelSourceHealth } from '../types/novel-health'

export const NOVEL_STALE_MS = 60 * 60 * 1000      // 1 小时
export const NOVEL_EXPIRED_MS = 24 * 60 * 60 * 1000 // 24 小时

/** 是否过期。空记录视为过期。 */
export function isNovelHealthStale(
  siteId: string,
  results: Record<string, NovelSourceHealth>,
): boolean {
  const r = results[siteId]
  if (!r) return true
  return Date.now() - r.checkedAt > NOVEL_STALE_MS
}

/** 色点 class 映射。stale 一律降级为 unknown（灰）。 */
export function novelDotClassFor(
  siteId: string,
  results: Record<string, NovelSourceHealth>,
): 'dot-healthy' | 'dot-degraded' | 'dot-unhealthy' | 'dot-unknown' {
  const r = results[siteId]
  if (!r) return 'dot-unknown'
  if (Date.now() - r.checkedAt > NOVEL_STALE_MS) return 'dot-unknown'
  if (r.status === 'healthy') return 'dot-healthy'
  if (r.status === 'degraded') return 'dot-degraded'
  return 'dot-unhealthy'
}

/** 相对时间文案。>24h 返回「过期」。 */
export function novelFormatRelativeTime(checkedAt: number): string {
  const delta = Date.now() - checkedAt
  if (delta < 60 * 1000) return '刚刚'
  if (delta < NOVEL_STALE_MS) return `${Math.floor(delta / (60 * 1000))} 分钟前`
  if (delta < NOVEL_EXPIRED_MS) return `${Math.floor(delta / NOVEL_STALE_MS)} 小时前`
  return '过期'
}

/** 导出记录专用相对时间：1 分钟内「刚刚」，之后按分钟/小时/天，超过 7 天显示具体日期。 */
export function novelFormatRecordTime(ts: number): string {
  const delta = Date.now() - ts
  const MIN = 60 * 1000
  const HOUR = 60 * MIN
  const DAY = 24 * HOUR
  if (delta < MIN) return '刚刚'
  if (delta < HOUR) return Math.floor(delta / MIN) + ' 分钟前'
  if (delta < DAY) return Math.floor(delta / HOUR) + ' 小时前'
  if (delta < 7 * DAY) return Math.floor(delta / DAY) + ' 天前'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

/** 健康检测摘要文案。 */
export function summarizeNovelHealth(r: NovelSourceHealth): string {
  if (r.status === 'healthy') {
    const countPart = r.searchResultCount !== undefined
      ? `${r.searchResultCount} 条结果`
      : '可达'
    return `健康 (${r.latencyMs ?? 0}ms · ${countPart})`
  }
  if (r.status === 'degraded') {
    const fails = r.capabilities
      ? Object.entries(r.capabilities).filter(([, s]) => s === 'fail').map(([k]) => k)
      : []
    return `部分异常 (${fails.join('/') || '未知'})`
  }
  if (r.status === 'unhealthy') {
    return `失败: ${r.error ?? '未知错误'}`
  }
  return ''
}

/** 启动时清理孤儿：返回新字典，不 mutate 入参。 */
export function pruneNovelHealthOrphans(
  results: Record<string, NovelSourceHealth>,
  validIds: string[],
): Record<string, NovelSourceHealth> {
  const valid = new Set(validIds)
  const out: Record<string, NovelSourceHealth> = {}
  for (const id of Object.keys(results)) {
    if (valid.has(id)) out[id] = results[id]
  }
  return out
}
