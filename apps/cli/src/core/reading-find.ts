// apps/cli/src/core/reading-find.ts
// 小说 / 漫画找书出参的共用构造器：limit 钳制与 coverage 计算只有一份口径。
// 每个适配器恰好对应一个 outcome（无搜索能力也落账），因此
// answered + failed + skipped === outcomes.length，coverage 不会虚报「搜了没搜的源」。

export interface ReadingOutcomeLike {
  ok: boolean
  skipped?: boolean
}

export interface ReadingCoverage {
  sources: number
  answered: number
  failed: number
  skipped: number
}

export interface ReadingPayload<T> {
  items: T[]
  total: number
  coverage: ReadingCoverage
  timedOut: boolean
}

export const READING_LIMIT_MIN = 1
export const READING_LIMIT_MAX = 50
export const READING_DEFAULT_LIMIT = 20

export function clampReadingLimit(limit?: number): number {
  return Math.min(Math.max(limit ?? READING_DEFAULT_LIMIT, READING_LIMIT_MIN), READING_LIMIT_MAX)
}

export function buildReadingPayload<R, T>(
  results: readonly R[],
  outcomes: readonly ReadingOutcomeLike[],
  sources: number,
  limit: number | undefined,
  map: (result: R) => T,
): ReadingPayload<T> {
  const items = results.slice(0, clampReadingLimit(limit)).map(map)
  const answered = outcomes.filter(o => o.ok).length
  const skipped = outcomes.filter(o => o.skipped).length
  return {
    items,
    total: results.length,
    coverage: {
      sources,
      answered,
      failed: outcomes.length - answered - skipped,
      skipped,
    },
    timedOut: false,
  }
}
