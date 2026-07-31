/**
 * 视频源健康检测 —— 纯函数工具层。
 *
 * 全部为纯函数：入参是 results 字典与目标 siteId，输出字符串 / boolean / 新字典。
 * 不依赖 Pinia / Vue / uni，便于在 vitest 中独立测。
 */

import type { SiteHealth } from '@/stores/site-health'

export const STALE_MS = 60 * 60 * 1000      // 1 小时
export const EXPIRED_MS = 24 * 60 * 60 * 1000  // 24 小时

/**
 * 是否过期。空记录视为过期（与 stale 同义）。
 */
export function isStale(siteId: string, results: Record<string, SiteHealth>): boolean {
  const r = results[siteId]
  if (!r) return true
  return Date.now() - r.checkedAt > STALE_MS
}

/**
 * 色点 class 映射。stale 一律降级为 unknown（灰）。
 */
export function dotClassFor(
  siteId: string,
  results: Record<string, SiteHealth>,
): 'dot-healthy' | 'dot-degraded' | 'dot-unhealthy' | 'dot-unknown' {
  const r = results[siteId]
  if (!r) return 'dot-unknown'
  if (Date.now() - r.checkedAt > STALE_MS) return 'dot-unknown'
  if (r.status === 'healthy') return 'dot-healthy'
  if (r.status === 'degraded') return 'dot-degraded'
  return 'dot-unhealthy'
}

/**
 * 相对时间文案。`> 24h` 返回「过期」（用于 stale 弹层提示）。
 */
export function formatRelativeTime(checkedAt: number): string {
  const delta = Date.now() - checkedAt
  if (delta < 60 * 1000) return '刚刚'
  if (delta < STALE_MS) return `${Math.floor(delta / (60 * 1000))} 分钟前`
  if (delta < EXPIRED_MS) return `${Math.floor(delta / STALE_MS)} 小时前`
  return '过期'
}

/**
 * 编辑页「测试连接」按钮右侧行内文案。healthy 带延迟+分类数；unhealthy 带错误。
 */
export function summarizeTestResult(r: SiteHealth): string {
  if (r.status === 'healthy') {
    const countPart = r.categoryCount === 0 ? '无分类数据' : `${r.categoryCount} 分类`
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

/**
 * 启动时清理孤儿：返回新字典，不 mutate 入参。
 */
export function pruneOrphans(
  results: Record<string, SiteHealth>,
  validIds: string[],
): Record<string, SiteHealth> {
  const valid = new Set(validIds)
  const out: Record<string, SiteHealth> = {}
  for (const id of Object.keys(results)) {
    if (valid.has(id)) out[id] = results[id]
  }
  return out
}
