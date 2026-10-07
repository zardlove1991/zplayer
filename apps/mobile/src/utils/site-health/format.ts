/**
 * 视频源健康检测 —— 纯函数工具层（C13 收编：实现为 shared/video 的 format
 * 工厂域绑定，此处保留原名导出——UI 消费点与测试锁按原路径引用）。
 */

import { createSourceHealthFormat, SOURCE_HEALTH_EXPIRED_MS, SOURCE_HEALTH_STALE_MS } from '@zplayer/shared/core'
import type { SiteHealth } from '@/types/site-health'

export const STALE_MS = SOURCE_HEALTH_STALE_MS // 1 小时
export const EXPIRED_MS = SOURCE_HEALTH_EXPIRED_MS // 24 小时

const fmt = createSourceHealthFormat<SiteHealth>({
  healthySuffix: r => ` · ${r.categoryCount === 0 ? '无分类数据' : `${r.categoryCount} 分类`}`,
})

/** 是否过期。空记录视为过期（与 stale 同义）。 */
export const isStale = fmt.isStale

/** 色点 class 映射。stale 一律降级为 unknown（灰）。 */
export const dotClassFor = fmt.dotClassFor

/** 相对时间文案。`> 24h` 返回「过期」（用于 stale 弹层提示）。 */
export const formatRelativeTime = fmt.formatRelativeTime

/** 编辑页「测试连接」按钮右侧行内文案。healthy 带延迟+分类数；unhealthy 带错误。 */
export const summarizeTestResult = fmt.summarize

/** 启动时清理孤儿：返回新字典，不 mutate 入参。 */
export const pruneOrphans = fmt.pruneOrphans
