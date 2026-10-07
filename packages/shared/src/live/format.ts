/**
 * 直播源健康检测 —— 纯函数工具层（C13 收编：实现为 core/source-health format
 * 工厂的域绑定；原「对齐 site-health/format.ts」的五件套按原名导出）。
 */

import { createSourceHealthFormat, SOURCE_HEALTH_EXPIRED_MS, SOURCE_HEALTH_STALE_MS } from '../core/source-health'
import type { LiveHealth } from './types'

export const STALE_MS = SOURCE_HEALTH_STALE_MS // 1 小时
export const EXPIRED_MS = SOURCE_HEALTH_EXPIRED_MS // 24 小时

const fmt = createSourceHealthFormat<LiveHealth>({
  // live 的 healthy 计数段可整体缺省（channelCount undefined 时不输出「 · 」段）
  healthySuffix: r => (r.channelCount === undefined ? '' : ` · ${r.channelCount} 频道`),
})

/** 是否过期。空记录视为过期（与 stale 同义）。 */
export const isStale = fmt.isStale

/** 色点 class 映射。stale 一律降级为 unknown（灰）。 */
export const dotClassFor = fmt.dotClassFor

/** 相对时间文案。`> 24h` 返回「过期」（用于 stale 弹层提示）。 */
export const formatRelativeTime = fmt.formatRelativeTime

/** 健康状态行内摘要：healthy 带延迟+频道数；degraded 带失败能力；unhealthy 带错误。 */
export const summarizeTestResult = fmt.summarize

/** 启动时清理孤儿：返回新字典，不 mutate 入参。 */
export const pruneOrphans = fmt.pruneOrphans

/**
 * EPG 节目名 → 点播搜索关键字。
 *
 * EPG 标题常带播出日期/期号后缀（51zmt 实测："今日说法-2026-173"、"开讲啦-2026-29"，
 * 央视官网 EPG 还有 "新闻联播 20260919" 形态），整串搜点播源命中率低，
 * 剥掉尾部日期/期号再搜。剥不干净时原样返回，不影响能整串命中的源。
 */
export function epgTitleToSearchKeyword(title: string): string {
  const stripped = title
    .replace(/[-–—]\s*\d{4}([-\d]*)\s*$/, '')
    .replace(/[\s-]*\d{4}-\d{1,4}\s*$/, '')
    .replace(/[\s-]*\d{8}\s*$/, '')
    .trim()
  return stripped || title.trim()
}
