/**
 * 小说域匹配算法
 *
 * 提供：
 *   - normalizeNovelKey: 字符串归一化（trim + lowercase + 折叠空白）
 *   - pickBestMatch: 4 级优先级匹配（精确双匹配 > 标题包含+作者精确 > 仅标题精确 > 仅标题包含）
 *   - novelMergeKey: 跨源合并键（aggregatedSearch 用）
 *
 * 行为零变化：保留原 useNovel.ts / useNovelRanking.ts / novel-reader/index.vue
 * 三处内联实现的口径。
 */
import type { NovelSearchResult } from './types'

/** 字符串归一化。null / undefined → ''。 */
export function normalizeNovelKey(s: string | null | undefined): string {
  return (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
}

/**
 * 4 级优先级匹配：
 *   1. 标题与作者完全匹配
 *   2. 标题包含 + 作者精确
 *   3. 仅标题完全匹配
 *   4. 标题包含（兜底）
 */
export function pickBestMatch(
  candidates: NovelSearchResult[],
  title: string,
  author: string,
): NovelSearchResult | null {
  if (!candidates.length) return null
  const tNorm = normalizeNovelKey(title)
  const aNorm = normalizeNovelKey(author)

  const exact = candidates.find(
    c => normalizeNovelKey(c.title) === tNorm && normalizeNovelKey(c.author) === aNorm,
  )
  if (exact) return exact

  const titleAndAuthor = candidates.find(
    c => normalizeNovelKey(c.title).includes(tNorm) && normalizeNovelKey(c.author) === aNorm,
  )
  if (titleAndAuthor) return titleAndAuthor

  const titleOnly = candidates.find(c => normalizeNovelKey(c.title) === tNorm)
  if (titleOnly) return titleOnly

  return candidates.find(c => normalizeNovelKey(c.title).includes(tNorm)) || null
}

/** 跨源合并键：与 useNovel.ts:80 的 mergeKey 算法一致。 */
export function novelMergeKey(title: string, author: string): string {
  return `${normalizeNovelKey(title)}::${normalizeNovelKey(author)}`
}
