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
  finalizeByPreferred,
  normalizeReadingTitle,
  runSourceSearch,
  stripCategoryTags,
  type ReadingOutcome,
  type ReadingSearchOpts,
} from '../../core/reading-kernel'

// ─── 归一 / 合并（comic 无现成合并函数，新建；不与 novel 的 mergeSourceBooks 重名） ──

/** 剥离书名前置分类标签（'[全职]斗罗大陆' → '斗罗大陆'），全剥光时回退原标题。 */
export function stripComicCategoryTags(title: string): string {
  return stripCategoryTags(title)
}

/** 合并键用归一书名 + 第一作者（小写、去空白）；展示仍用剥离后的原标题。 */
export function normalizeComicTitle(title: string): string {
  return normalizeReadingTitle(title)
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
  return finalizeByPreferred(mergedMap, preferredKey)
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
    catch (err) {
      // 只容忍「平台传输未注入」这一合法纯 Node 状态；其他构造异常是代码缺陷，
      // 必须显式暴露——静默吞掉会让内置站凭空消失，还误报成「没配源」。
      const msg = (err as Error)?.message || ''
      if (msg.includes('PlatformHttp 未注入')) return
      console.error('[comic] 内置漫画适配器构造失败：', err)
      throw err
    }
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

/** 适配器展示名可能含外部文本，出参仍走 safeString。 */
export type ComicSourceOutcome = ReadingOutcome

export interface ComicSearchOpts extends ReadingSearchOpts {
  /** 首选源 key（置顶） */
  preferredKey?: string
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
  const mergedMap = new Map<string, MergedComicResult>()
  const outcomes = await runSourceSearch(
    keyword,
    adapters,
    opts,
    (site, items) => mergeComicItems(mergedMap, site, items as ComicListItem[]),
  )
  return {
    results: finalizeComicResults(mergedMap, opts.preferredKey ?? ''),
    outcomes,
  }
}
