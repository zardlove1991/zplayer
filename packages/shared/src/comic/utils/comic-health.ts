/**
 * 漫画源健康检测 —— 纯函数工具层（C13 收编：实现为 core/source-health format
 * 工厂的域绑定，此处保留域前缀别名——UI 消费点与测试锁按原名引用）。
 */

import { createSourceHealthFormat, SOURCE_HEALTH_EXPIRED_MS, SOURCE_HEALTH_STALE_MS } from '../../core/source-health'
import type { ComicSourceHealth } from '../types/comic-health'

export const COMIC_STALE_MS = SOURCE_HEALTH_STALE_MS // 1 小时
export const COMIC_EXPIRED_MS = SOURCE_HEALTH_EXPIRED_MS // 24 小时

const fmt = createSourceHealthFormat<ComicSourceHealth>({
  healthySuffix: r => (r.searchResultCount !== undefined ? ` · ${r.searchResultCount} 条结果` : ' · 可达'),
})

/** 是否过期。空记录视为过期。 */
export const isComicHealthStale = fmt.isStale

/** 色点 class 映射。stale 一律降级为 unknown（灰）。 */
export const comicDotClassFor = fmt.dotClassFor

/** 相对时间文案。>24h 返回「过期」。 */
export const comicFormatRelativeTime = fmt.formatRelativeTime

/** 健康检测摘要文案。 */
export const summarizeComicHealth = fmt.summarize

/** 启动时清理孤儿：返回新字典，不 mutate 入参。 */
export const pruneComicHealthOrphans = fmt.pruneOrphans
