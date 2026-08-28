// packages/shared/src/video/intro-skip/aniskip.ts
// AniSkip v2 API：URL 拼装 + 响应解析（纯函数，无 IO）。
// 请求本体在 useIntroSkip.fetchIntervals（要走 http() 注入与配置）。
import type { EpisodeSkipData, SkipInterval } from '../stores/intro-skip'

export interface AniskipRawResult {
  interval?: { startTime?: number; endTime?: number }
  skipType?: string
  voteCount?: number
}

export interface AniskipResponse {
  found?: boolean
  results?: AniskipRawResult[]
}

/** v1 只消费 op/ed；recap/mixed-* 忽略（spec §2 非目标）。 */
function pickInterval(res: AniskipResponse, type: string): SkipInterval | undefined {
  const candidates = (res.results || []).filter((r) => {
    if (r.skipType !== type || !r.interval) return false
    const { startTime: s, endTime: e } = r.interval
    return Number.isFinite(s) && Number.isFinite(e) && (s as number) >= 0 && (e as number) > (s as number)
  })
  if (!candidates.length) return undefined
  candidates.sort((a, b) => (b.voteCount ?? 0) - (a.voteCount ?? 0))
  const i = candidates[0].interval!
  return { start: i.startTime as number, end: i.endTime as number }
}

/** 响应 → 本集区间数据；无有效数据返回 null。 */
export function parseAniskipResponse(res: AniskipResponse | null | undefined): EpisodeSkipData | null {
  if (!res || res.found !== true || !Array.isArray(res.results)) return null
  const op = pickInterval(res, 'op')
  const ed = pickInterval(res, 'ed')
  if (!op && !ed) return null
  return { op, ed, fetchedAt: Date.now() }
}

export function buildAniskipUrl(baseUrl: string, malId: number, episode: number): string {
  const base = baseUrl.replace(/\/+$/, '')
  return `${base}/api/v2/skip-times/${malId}/${episode}?types=op&types=ed`
}
