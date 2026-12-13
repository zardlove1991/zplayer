// packages/shared/src/comic/adapters/cli-search.ts
// 漫画跨源搜索纯内核（第 8 步）：零 store / 零 barrel / 零副作用，CLI 纯 Node 可直接用。
// App 的 factory / useComic 保持原样读 store；CLI 另走显式入参路径，不引入全局注册缝。
//
// 依赖检查：CopyMangaAdapter / RuleBasedComicAdapter → core/http + core/types（精确路径）
//   + node-html-parser + core/rule-diagnostics；超时与会话熔断复用 novel 的纯内核。
//   全图无 vue / pinia / persist-migrations / abort-shim。

import type { IComicAdapter, ComicListItem } from './types'
import type { ComicSourceRule } from './rule-types'
import { RuleBasedComicAdapter } from './sites/rule-based'
import { CopyMangaAdapter } from './sites/copymanga'
import { RELA_SITES, RELA_WEB } from './sites/rela'
import {
  isSourceBreakerActive,
  reportSourceOutcome,
  withSourceTimeout,
  NOVEL_SOURCE_TIMEOUT_MS,
} from '../../novel/utils/novel-source-kernel'

// ─── 归一 / 合并（comic 无现成合并函数，新建；不与 novel 的 mergeSourceBooks 重名） ──

/** 剥离书名前置分类标签（'[全职]斗罗大陆' → '斗罗大陆'），全剥光时回退原标题。 */
export function stripComicCategoryTags(title: string): string {
  const raw = (title || '').trim()
  let t = raw
  while (/^[\[【][^\]】]*[\]】]/.test(t)) t = t.replace(/^[\[【][^\]】]*[\]】]\s*/, '').trim()
  return t || raw
}

/** 合并键用归一书名 + 第一作者（小写、去空白）；展示仍用剥离后的原标题。 */
export function normalizeComicTitle(title: string): string {
  return stripComicCategoryTags(title).toLowerCase().replace(/\s+/g, '')
}

export function comicMergeKey(title: string, authors?: string[]): string {
  const author = (authors?.[0] || '').trim().toLowerCase().replace(/\s+/g, '')
  return `${normalizeComicTitle(title)}::${author}`
}

export interface MergedComicResult {
  key: string
  title: string
  author: string
  lastChapter?: string
  /** 首选（置顶）站的 key */
  preferredSite: string
  primary: ComicListItem
  sources: ComicListItem[]
  sourceCount: number
}

/** 跨源单源条目合并进共享 Map（按书名+作者合并组去重补字段）。 */
export function mergeComicItems(
  mergedMap: Map<string, MergedComicResult>,
  site: string,
  items: readonly ComicListItem[],
): void {
  for (const item of items) {
    const key = comicMergeKey(item.title, item.authors)
    const existing = mergedMap.get(key)
    if (existing) {
      existing.sources.push(item)
      existing.sourceCount++
      if (!existing.lastChapter && item.lastChapter) existing.lastChapter = item.lastChapter
      continue
    }
    mergedMap.set(key, {
      key,
      title: stripComicCategoryTags(item.title),
      author: item.authors?.[0] || '',
      lastChapter: item.lastChapter,
      preferredSite: site,
      primary: item,
      sources: [item],
      sourceCount: 1,
    })
  }
}

/** 首选源置顶 + sourceCount 排序，产出最终结果。 */
export function finalizeComicResults(
  mergedMap: Map<string, MergedComicResult>,
  preferredKey: string,
): MergedComicResult[] {
  if (preferredKey) {
    for (const merged of mergedMap.values()) {
      if (merged.preferredSite === preferredKey) continue
      const hit = merged.sources.find(s => s.site === preferredKey)
      if (!hit) continue
      merged.primary = hit
      merged.preferredSite = hit.site
      merged.sources = [hit, ...merged.sources.filter(s => s !== hit)]
    }
  }
  return Array.from(mergedMap.values()).sort((a, b) => {
    if (b.sourceCount !== a.sourceCount) return b.sourceCount - a.sourceCount
    return a.title.localeCompare(b.title)
  })
}

// ─── 显式入参的适配器工厂与搜索编排 ─────────────────────────

/**
 * 内置漫画适配器（copymanga + rela 镜像，同后端）。CLI 没有 enabledBuiltinKeys
 * 概念，默认全开；平台传输未注入（如纯 Node 未初始化）时跳过，不影响规则源。
 */
export function createBuiltinComicAdapters(): IComicAdapter[] {
  const out: IComicAdapter[] = []
  const push = (make: () => IComicAdapter): void => {
    try { out.push(make()) }
    catch { /* PlatformHttp 未注入：跳过该内置站 */ }
  }
  push(() => new CopyMangaAdapter())
  for (const s of RELA_SITES) {
    push(() => new CopyMangaAdapter({
      ...s,
      webUrl: RELA_WEB,
      referer: `${RELA_WEB}/`,
    }))
  }
  return out
}

export interface ComicAdapterOpts {
  /** 是否包含内置站（copymanga + rela），默认 true；测试可传 false 只走规则源 */
  includeBuiltin?: boolean
}

/**
 * 用显式清单构造适配器（不读 Pinia store）：内置站 + 用户导入规则。
 * 非法规则跳过；按 adapter.key 去重（与 App factory 的 ruleKeyFromOrigin 同一算法，
 * 这里直接用 adapter.key，避免把带 store 的 factory 拖进 CLI 模块图）。
 */
export function createComicAdapters(
  rules: readonly ComicSourceRule[],
  opts: ComicAdapterOpts = {},
): IComicAdapter[] {
  const out: IComicAdapter[] = []
  const seen = new Set<string>()
  if (opts.includeBuiltin !== false) {
    for (const adapter of createBuiltinComicAdapters()) {
      if (seen.has(adapter.key)) continue
      seen.add(adapter.key)
      out.push(adapter)
    }
  }
  for (const rule of rules || []) {
    if (!rule || typeof rule.name !== 'string' || !rule.name || typeof rule.origin !== 'string' || !rule.origin) continue
    try {
      const adapter = new RuleBasedComicAdapter(rule)
      if (seen.has(adapter.key)) continue
      seen.add(adapter.key)
      out.push(adapter)
    }
    catch { /* 非法规则跳过，不让一条坏规则废掉整次搜索 */ }
  }
  return out
}

export interface ComicSourceOutcome {
  key: string
  /** 适配器展示名（来自规则，可能含外部文本，出参仍走 safeString） */
  name: string
  ok: boolean
  count: number
  /** 被健康门控 / 会话熔断跳过（未发请求），不是失败 */
  skipped?: boolean
  reason?: string
}

export interface ComicSearchOpts {
  /** 单源超时（毫秒），缺省复用 novel 内核 8s */
  timeoutMs?: number
  /** 首选源 key（置顶） */
  preferredKey?: string
  /** 健康门控由调用方注入；CLI 不传 = 只走纯会话熔断 */
  isSourceGated?: (siteKey: string) => boolean
  /** 每源落定回调（覆盖率统计） */
  onSourceDone?: (outcome: ComicSourceOutcome) => void
}

export interface ComicSearchRunResult {
  results: MergedComicResult[]
  outcomes: ComicSourceOutcome[]
}

/** 跨源并发搜索 + 合并：单源超时、失败不连坐、按书名+作者合并、首选源置顶、sourceCount 排序。 */
export async function runComicSearch(
  keyword: string,
  adapters: readonly IComicAdapter[],
  opts: ComicSearchOpts = {},
): Promise<ComicSearchRunResult> {
  const timeoutMs = opts.timeoutMs ?? NOVEL_SOURCE_TIMEOUT_MS
  const mergedMap = new Map<string, MergedComicResult>()
  const outcomes: ComicSourceOutcome[] = []

  const searchable = adapters.filter(a => a.capabilities.search && typeof a.search === 'function')
  await Promise.allSettled(searchable.map(async (adapter) => {
    const emit = (o: ComicSourceOutcome) => {
      outcomes.push(o)
      opts.onSourceDone?.(o)
    }
    if (opts.isSourceGated?.(adapter.key) || isSourceBreakerActive(adapter.key)) {
      emit({ key: adapter.key, name: adapter.name, ok: false, count: 0, skipped: true })
      return
    }
    try {
      const items = await withSourceTimeout(adapter.search!(keyword), timeoutMs, '搜索超时')
      mergeComicItems(mergedMap, adapter.key, items)
      reportSourceOutcome(adapter.key, true)
      emit({ key: adapter.key, name: adapter.name, ok: true, count: items.length })
    }
    catch (error) {
      reportSourceOutcome(adapter.key, false)
      emit({
        key: adapter.key,
        name: adapter.name,
        ok: false,
        count: 0,
        reason: (error as Error)?.message || '搜索失败',
      })
    }
  }))

  return {
    results: finalizeComicResults(mergedMap, opts.preferredKey ?? ''),
    outcomes,
  }
}
