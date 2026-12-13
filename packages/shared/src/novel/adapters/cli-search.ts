// packages/shared/src/novel/adapters/cli-search.ts
// 小说跨源搜索纯内核（第 7 步）：零 store / 零 barrel / 零副作用，CLI 纯 Node 可直接用。
// App 的 useNovel.ts 转发本文件的合并函数与搜索编排，行为不变；CLI 另走显式入参路径，
// 不引入全局注册缝（factory / store 读 Pinia 的地方保持原样）。
//
// 依赖检查：RuleBasedAdapter → node-html-parser + core/rule-diagnostics（精确路径）
//   + adapters/utils（已改精确 core/http）+ novel-status + core/concurrency；
//   novel-source-kernel（超时 + 会话熔断纯 Map）。全图无 vue / pinia / persist-migrations。

import type { INovelAdapter, NovelSearchResult } from './types'
import type { NovelSourceRule } from './rule-types'
import { RuleBasedAdapter } from './sites/rule-based'
import { novelMergeKey } from './match'
import { cleanText } from './utils'
import {
  isSourceBreakerActive,
  reportSourceOutcome,
  withSourceTimeout,
  NOVEL_SOURCE_TIMEOUT_MS,
} from '../utils/novel-source-kernel'

// ─── 合并结果类型（useNovel.ts 原位置 type-only re-export，消费方不变） ──

export interface MergedSearchResult {
  /** Composite key for v-for: `${title}::${author}` */
  key: string
  title: string
  author: string
  description?: string
  coverUrl?: string
  latestChapter?: string
  /** 连载状态原文（合并时取首个非空源的结果） */
  status?: string
  /** The site key of the preferred (first) result */
  preferredSite: string
  /** The first (preferred) search result */
  primary: NovelSearchResult
  /** All results across sites for this title+author */
  sources: NovelSearchResult[]
  /** Number of sites that have this book */
  sourceCount: number
}

/**
 * 标题前置分类标签剥离：'[玄幻]斗罗大陆' / '【玄幻】斗罗大陆' → '斗罗大陆'（可连续多段）。
 * 源站把分类写进书名会破坏跨源合并（同一本《神澜奇域无双珠》因 [玄幻]/[盲鱼] 前缀分裂成两卡）
 * 并污染展示。全剥光时回退原标题（防纯标签型标题变空串）。
 */
export function stripTitleCategoryTags(title: string): string {
  const raw = (title || '').trim()
  let t = raw
  while (/^[\[【][^\]】]*[\]】]/.test(t)) t = t.replace(/^[\[【][^\]】]*[\]】]\s*/, '').trim()
  return t || raw
}

/** 最新章文案清洗：剥离源站解析残留的 HTML 属性垃圾（实测形态 'target= _blank尾声'）。 */
export function sanitizeLatestChapterText(text: string): string {
  return cleanText((text || '').replace(/target\s*=\s*["']?_blank["']?/gi, ''))
}

/** 单源书籍合并进共享 Map（按 title+author 合并组原地去重补字段） */
export function mergeSourceBooks(
  mergedMap: Map<string, MergedSearchResult>,
  site: string,
  books: NovelSearchResult[],
): void {
  for (const book of books) {
    // 标题剥分类前缀后再参与合并键 —— 前缀不同的同书跨源聚成一组，展示用干净标题
    const title = stripTitleCategoryTags(book.title)
    const mergeKey = novelMergeKey(title, book.author)
    const existing = mergedMap.get(mergeKey)
    if (existing) {
      existing.sources.push(book)
      existing.sourceCount++
      if (!existing.coverUrl && book.coverUrl) existing.coverUrl = book.coverUrl
      if (!existing.status && book.status) existing.status = book.status
      if (!existing.latestChapter && book.latestChapter) {
        existing.latestChapter = sanitizeLatestChapterText(book.latestChapter)
      }
    }
    else {
      mergedMap.set(mergeKey, {
        key: mergeKey,
        title,
        author: book.author,
        description: book.description,
        coverUrl: book.coverUrl,
        latestChapter: book.latestChapter ? sanitizeLatestChapterText(book.latestChapter) : book.latestChapter,
        status: book.status,
        preferredSite: site,
        primary: book,
        sources: [book],
        sourceCount: 1,
      })
    }
  }
}

/** 首选源置顶 + sourceCount 排序，产出快照/最终结果 */
export function finalizeMergedResults(
  mergedMap: Map<string, MergedSearchResult>,
  preferredKey: string,
): MergedSearchResult[] {
  // 首选源置顶：源管理选定的当前书源（currentSourceKey）在该书合并组内有候选时，
  // 优先作为搜索结果入口（preferredSite/primary）。幂等：反复套用无副作用。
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
 * 用显式规则清单构造规则适配器（不读 Pinia store）。
 * 非法规则跳过；按 origin 派生的 key 去重（与 App factory 的 ruleKeyFromOrigin 同一算法，
 * 这里直接用 adapter.key，避免把带 store 的 factory 拖进 CLI 模块图）。
 */
export function createNovelAdapters(rules: readonly NovelSourceRule[]): INovelAdapter[] {
  const out: INovelAdapter[] = []
  const seen = new Set<string>()
  for (const rule of rules || []) {
    // 与 App store 的 importRules 同一校验：缺 name / origin 的规则不参与构造，
    // 否则空 origin 会生成一个 key='' 的"幽灵源"，把全集搜索也拉进来。
    if (!rule || typeof rule.name !== 'string' || !rule.name || typeof rule.origin !== 'string' || !rule.origin) continue
    try {
      const adapter = new RuleBasedAdapter(rule)
      if (seen.has(adapter.key)) continue
      seen.add(adapter.key)
      out.push(adapter)
    }
    catch { /* 非法规则跳过，不让一条坏规则废掉整次搜索 */ }
  }
  return out
}

export interface NovelSourceOutcome {
  key: string
  /** 适配器展示名（来自用户导入的规则，可能含外部文本，出参仍走 safeString） */
  name: string
  ok: boolean
  count: number
  /** 被健康门控 / 会话熔断跳过（未发请求），不是「源挂了」 */
  skipped?: boolean
  reason?: string
}

export interface NovelSearchOpts {
  /** 单源超时（毫秒），缺省 8s */
  timeoutMs?: number
  /** 首选源 key（置顶），CLI 不传则不置顶，与 Pinia 未就绪时 App 行为一致 */
  preferredKey?: string
  /** 健康门控（读 App store 的 isSourceGated）由调用方注入；CLI 不传 = 只走纯会话熔断 */
  isSourceGated?: (siteKey: string) => boolean
  /** 每源落定回调（渐进上屏 / 覆盖率统计） */
  onSourceDone?: (outcome: NovelSourceOutcome) => void
}

export interface NovelSearchRunResult {
  results: MergedSearchResult[]
  outcomes: NovelSourceOutcome[]
}

/**
 * 跨源并发搜索 + 合并：单源超时、失败不连坐、按 title+author 合并、首选源置顶、
 * sourceCount 排序。会话熔断用模块级纯内核（与 App gate 共用同一 Map）；
 * 健康门控是显式可选回调（CLI 没有 Pinia，不传即不门控）。
 */
export async function runNovelSearch(
  keyword: string,
  adapters: readonly INovelAdapter[],
  opts: NovelSearchOpts = {},
): Promise<NovelSearchRunResult> {
  const timeoutMs = opts.timeoutMs ?? NOVEL_SOURCE_TIMEOUT_MS
  const mergedMap = new Map<string, MergedSearchResult>()
  const outcomes: NovelSourceOutcome[] = []

  const searchable = adapters.filter(a => a.capabilities.search && typeof a.search === 'function')
  await Promise.allSettled(searchable.map(async (adapter) => {
    const emit = (o: NovelSourceOutcome) => {
      outcomes.push(o)
      opts.onSourceDone?.(o)
    }
    // 健康门控（App 注入）或会话熔断（纯内核）命中 → 静默跳过，不发请求
    if (opts.isSourceGated?.(adapter.key) || isSourceBreakerActive(adapter.key)) {
      emit({ key: adapter.key, name: adapter.name, ok: false, count: 0, skipped: true })
      return
    }
    try {
      const books = await withSourceTimeout(adapter.search!(keyword), timeoutMs, '搜索超时')
      mergeSourceBooks(mergedMap, adapter.key, books)
      reportSourceOutcome(adapter.key, true)
      emit({ key: adapter.key, name: adapter.name, ok: true, count: books.length })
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
    results: finalizeMergedResults(mergedMap, opts.preferredKey ?? ''),
    outcomes,
  }
}
