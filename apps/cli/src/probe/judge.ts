// apps/cli/src/probe/judge.ts
// 四态判定（spec §7.4）：所有阈值集中在此文件，纯函数不碰 IO。
// skipped 是第四态：「无法探测」与「探测失败」是两件事，混同会污染统计与退出码。
export type ProbeStatus = 'ok' | 'degraded' | 'fail' | 'skipped'

export interface VideoFacts {
  depth: 0 | 1 | 2 | 3
  l0Error?: string
  l0Status?: number
  capabilities?: { categories?: boolean, search?: boolean, detail?: boolean, playUrl?: boolean }
  categories?: { count?: number, error?: string }
  search?: { probeName?: string, hits?: number, selfHit?: boolean, error?: string }
  detail?: { playUrlCount?: number, lineCount?: number, error?: string }
  play?: { ok?: boolean, status?: number, error?: string }
}

export interface Verdict { status: ProbeStatus, reason?: string }

const TIMEOUT_RE = /timeout|abort/i

export function judgeVideo(facts: VideoFacts): Verdict {
  if (facts.l0Error) {
    return { status: 'fail', reason: TIMEOUT_RE.test(facts.l0Error) ? 'timeout' : 'network-error' }
  }
  if (facts.depth >= 1) {
    if (facts.capabilities?.categories === false) return { status: 'skipped', reason: 'capability-not-declared' }
    if (facts.categories?.error) return { status: 'fail', reason: 'http-error' }
    if ((facts.categories?.count ?? 0) === 0) return { status: 'fail', reason: 'no-categories' }
  }
  if (facts.depth >= 2) {
    if (facts.capabilities?.search === false || facts.capabilities?.detail === false) {
      return { status: 'skipped', reason: 'capability-not-declared' }
    }
    // no-anchor = 前 5 个分类全空，拿不到搜索锚点：源能取分类但内容为空，
    // 与「搜索接口报错」是两回事，分开报免得把空目录源当成搜索坏了
    if (facts.search?.error === 'no-anchor') return { status: 'degraded', reason: 'no-anchor' }
    if (facts.search?.error) return { status: 'degraded', reason: 'search-error' }
    if (facts.search && facts.search.selfHit === false) return { status: 'degraded', reason: 'search-no-self-hit' }
    if (facts.detail?.error) return { status: 'degraded', reason: 'detail-empty' }
  }
  if (facts.depth >= 3) {
    if (facts.capabilities?.playUrl === false) return { status: 'skipped', reason: 'capability-not-declared' }
    if (facts.play?.ok === false) {
      if (facts.play.status === 403) return { status: 'degraded', reason: 'http-403' }
      return { status: 'degraded', reason: 'play-unreachable' }
    }
  }
  return { status: 'ok' }
}

export interface LiveSourceFacts {
  parseError?: string
  channelCount: number
  probed: number
  okCount: number
}

/** 源级聚合：ok ≥70% / 30–70% degraded / <30% fail；0 频道 = fail（不除零）。
 *  分母是 probed（抽样时只算探过的）——用 channelCount 会让 200 频道抽 10 个的源恒 fail。 */
export function judgeLiveSource(facts: LiveSourceFacts): Verdict {
  if (facts.parseError) return { status: 'fail', reason: 'parse-error' }
  if (facts.channelCount === 0) return { status: 'fail', reason: 'no-channels' }
  const denom = facts.probed || facts.channelCount
  const ratio = facts.okCount / denom
  if (ratio >= 0.7) return { status: 'ok' }
  if (ratio >= 0.3) return { status: 'degraded' }
  return { status: 'fail' }
}

/** --strict-mobile：明文 http 源在 CLI 所在机器上确实通（不改 fail/degraded 事实），只把 ok 降级。
 *  收 Verdict 返回 Verdict：非 ok 分支原样透传，degraded 已有 reason 不被抹掉——video/live 两域同走此函数。 */
export function applyStrictMobile(verdict: Verdict, cleartext: boolean): Verdict {
  if (verdict.status === 'ok' && cleartext) return { status: 'degraded', reason: 'cleartext-blocked-on-mobile' }
  return verdict
}
