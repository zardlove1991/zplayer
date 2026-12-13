// packages/shared/src/core/reading-kernel.ts
// 小说 / 漫画共用的纯内核：分类标签剥离、首选源置顶排序、单源并发搜索编排。
// 零 store / 零 barrel；超时与会话熔断复用 novel-source-kernel（纯 Map，无 Pinia）。
// 抽取目的：跨源搜索的「哪些源算了、哪些没搜」只有一份口径，避免两边覆盖率先漂移。

import {
  isSourceBreakerActive,
  reportSourceOutcome,
  withSourceTimeout,
  NOVEL_SOURCE_TIMEOUT_MS,
} from '../novel/utils/novel-source-kernel'

/** 参与读物搜索的最小适配器形状（novel / comic 的 INovelAdapter / IComicAdapter 都满足）。 */
export interface ReadingSource {
  key: string
  name: string
  capabilities: { search: boolean }
  search?: (keyword: string) => Promise<unknown[]>
}

export interface ReadingOutcome {
  key: string
  name: string
  ok: boolean
  count: number
  /** 被门控 / 熔断 / 无搜索能力跳过（未发请求），不是「源挂了」 */
  skipped?: boolean
  reason?: string
}

export interface ReadingSearchOpts {
  timeoutMs?: number
  /** 健康门控由 App 注入；CLI 不传 = 只走纯会话熔断 */
  isSourceGated?: (key: string) => boolean
  onSourceDone?: (o: ReadingOutcome) => void
}

/** 标题前置分类标签剥离：'[玄幻]斗罗大陆' → '斗罗大陆'；全剥光时回退原标题。 */
export function stripCategoryTags(title: string): string {
  const raw = (title || '').trim()
  let t = raw
  while (/^[\[【][^\]】]*[\]】]/.test(t)) t = t.replace(/^[\[【][^\]】]*[\]】]\s*/, '').trim()
  return t || raw
}

/** 合并键用归一标题（小写、去空白）；展示仍用剥离后的原标题。 */
export function normalizeReadingTitle(title: string): string {
  return stripCategoryTags(title).toLowerCase().replace(/\s+/g, '')
}

export interface PreferredSortable {
  preferredSite: string
  primary: { site: string }
  sources: Array<{ site: string }>
  sourceCount: number
  title: string
}

/** 首选源置顶 + sourceCount 排序；置顶幂等（重复套用无副作用）。 */
export function finalizeByPreferred<T extends PreferredSortable>(
  mergedMap: Map<string, T>,
  preferredKey: string,
): T[] {
  if (preferredKey) {
    for (const merged of mergedMap.values()) {
      if (merged.preferredSite === preferredKey) continue
      const m = merged as PreferredSortable
      const hit = m.sources.find(s => s.site === preferredKey)
      if (!hit) continue
      m.primary = hit
      m.preferredSite = hit.site
      m.sources = [hit, ...m.sources.filter(s => s !== hit)]
    }
  }
  return Array.from(mergedMap.values()).sort((a, b) => {
    if (b.sourceCount !== a.sourceCount) return b.sourceCount - a.sourceCount
    return a.title.localeCompare(b.title)
  })
}

/**
 * 跨源并发搜索编排：
 *   1. 没有 search 能力的适配器显式发 `skipped / no-search-capability`，不静默漏计；
 *   2. 健康门控 / 会话熔断命中 → skipped（未发请求）；
 *   3. 单源超时、失败不连坐，成功复位熔断。
 *
 * 这样每个适配器恰好对应一个 outcome，`answered + failed + skipped === adapters.length`，
 * 上层 coverage.sources 才不会声称「搜了根本没搜的源」。
 */
export async function runSourceSearch(
  keyword: string,
  adapters: readonly ReadingSource[],
  opts: ReadingSearchOpts,
  merge: (site: string, items: unknown[]) => void,
): Promise<ReadingOutcome[]> {
  const timeoutMs = opts.timeoutMs ?? NOVEL_SOURCE_TIMEOUT_MS
  const outcomes: ReadingOutcome[] = []
  const emit = (o: ReadingOutcome): void => {
    outcomes.push(o)
    opts.onSourceDone?.(o)
  }

  // 无搜索能力的源（如只导入详情 / 正文规则的规则源）也要落账，否则覆盖率会虚报。
  for (const adapter of adapters) {
    if (!adapter.capabilities.search || typeof adapter.search !== 'function') {
      emit({ key: adapter.key, name: adapter.name, ok: false, count: 0, skipped: true, reason: 'no-search-capability' })
    }
  }

  const searchable = adapters.filter(a => a.capabilities.search && typeof a.search === 'function')
  await Promise.allSettled(searchable.map(async (adapter) => {
    if (opts.isSourceGated?.(adapter.key) || isSourceBreakerActive(adapter.key)) {
      emit({ key: adapter.key, name: adapter.name, ok: false, count: 0, skipped: true })
      return
    }
    try {
      const items = await withSourceTimeout(adapter.search!(keyword), timeoutMs, '搜索超时')
      merge(adapter.key, items)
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

  return outcomes
}
