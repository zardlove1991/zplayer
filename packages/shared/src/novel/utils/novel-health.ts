/**
 * 小说书源健康检测 —— 纯函数工具层（C13 收编：实现为 core/source-health format
 * 工厂的域绑定，此处保留域前缀别名——UI 消费点与测试锁按原名引用）。
 */

import { createSourceHealthFormat, SOURCE_HEALTH_EXPIRED_MS, SOURCE_HEALTH_STALE_MS } from '../../core/source-health'
import type { NovelSourceHealth } from '../types/novel-health'

export const NOVEL_STALE_MS = SOURCE_HEALTH_STALE_MS // 1 小时
export const NOVEL_EXPIRED_MS = SOURCE_HEALTH_EXPIRED_MS // 24 小时

const fmt = createSourceHealthFormat<NovelSourceHealth>({
  healthySuffix: r => (r.searchResultCount !== undefined ? ` · ${r.searchResultCount} 条结果` : ' · 可达'),
})

/** 是否过期。空记录视为过期。 */
export const isNovelHealthStale = fmt.isStale

/** 色点 class 映射。stale 一律降级为 unknown（灰）。 */
export const novelDotClassFor = fmt.dotClassFor

/** 相对时间文案。>24h 返回「过期」。 */
export const novelFormatRelativeTime = fmt.formatRelativeTime

/** 健康检测摘要文案。 */
export const summarizeNovelHealth = fmt.summarize

/** 启动时清理孤儿：返回新字典，不 mutate 入参。 */
export const pruneNovelHealthOrphans = fmt.pruneOrphans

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
