// 换源协调层：当前源播不了时，跨启用站搜同款 → 片名打分排序 → 加载目标站详情并对齐集数。
// 纯查询无副作用：不写 store、不切 currentSite，切换动作由调用方（desktop Player）完成，
// TV 端后续接入时复用同一套候选发现 + 集数对齐逻辑。
import { useFilm } from './useFilm'
import { useSource } from './useSource'
import { cleanTmdbKeyword, tmdbNormName } from '../tmdb'
import { pickPreferredFlagIndex, episodeUrlOf, parseEpisodeEntry } from '../utils/pick-flag'
import { parallelWithLimit } from '../../core/concurrency'
import type { CmsVideo, CmsVideoDetail } from '../adapters/types'

export interface SourceSwitchCandidate {
  siteId: string
  siteName: string
  video: CmsVideo
  /** 片名匹配分：100 精确 / 70 双向包含 / 65 原名精确 / 40 原名包含；年份一致 +15（规则同 matchLocalVideoByTitle） */
  score: number
}

export interface SourceSwitchTarget {
  siteId: string
  siteName: string
  detail: CmsVideoDetail
  /** 目标站使用的线路下标（与详情页同一口径：优先 m3u8 直链线路；线路名跨站无对齐意义） */
  flagIndex: number
  episodeIndex: number
  episodeName: string
}

export interface SourceSwitchEpisodeRef {
  /** 当前正在播的集名（如「第03集」），用于跨站按集名/集号对齐 */
  name: string
  index: number
}

/** 简体中文数字 → 阿拉伯数字（支持 一~九十九 / 直写数字）；不可解析返回 null。 */
function cnNumToArabic(s: string): number | null {
  if (/^\d+$/.test(s))
    return Number.parseInt(s, 10)
  if (s === '十')
    return 10
  const digits: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  if (s.length === 1)
    return digits[s] ?? null
  const m = s.match(/^(.)十(.)?$/)
  if (m)
    return (digits[m[1]] ?? 1) * 10 + (m[2] ? (digits[m[2]] ?? 0) : 0)
  return null
}

/**
 * 从原始片名提取季标记（第 N 季/部/期，支持中文数字与阿拉伯数字）。
 * 必须在 cleanTmdbKeyword 之前做——清洗会把「第二季」当噪声剥掉，归一化后无法区分季。
 * 无标记返回 null（基础作 / 第一季 / 不带季数的片名）。
 */
function seasonMarkerOf(raw: string): number | null {
  const m = raw.match(/第\s*([零一两二三四五六七八九十\d]+)\s*[季部期]/)
  if (!m)
    return null
  return cnNumToArabic(m[1])
}

/**
 * 片名匹配打分，规则与 matchLocalVideoByTitle 一致但不设命中门槛、返回原始分供排序。
 * 0 分 = 归一化后毫无交集（精确/包含/原名都没命中）。
 * 在此基础上加季一致性修正：cleanTmdbKeyword 会把「第二季」当噪声剥掉，导致不同季
 * 归一化后精确相等（都 100 分）——正在看第 N 季时只有基础作的源必须压下去，否则
 * 换源后集数按下标对齐会静默错季。
 */
export function scoreVideoMatch(
  title: string,
  video: Pick<CmsVideo, 'name' | 'year' | 'originName'>,
  year?: string,
): number {
  const target = tmdbNormName(cleanTmdbKeyword(title))
  if (!target || !video?.name)
    return 0
  const nameNorm = tmdbNormName(cleanTmdbKeyword(video.name))
  const originNorm = video.originName ? tmdbNormName(video.originName) : ''
  if (!nameNorm && !originNorm)
    return 0

  let score = 0
  if (nameNorm === target) {
    score = 100
  }
  else if (nameNorm.length >= 2 && (nameNorm.includes(target) || target.includes(nameNorm))) {
    score = 70
  }
  else if (originNorm === target) {
    score = 65
  }
  else if (originNorm.length >= 2 && (originNorm.includes(target) || target.includes(originNorm))) {
    score = 40
  }
  if (score <= 0)
    return 0
  if (originNorm && originNorm === target)
    score += 15
  else if (originNorm && originNorm.length >= 2 && (originNorm.includes(target) || target.includes(originNorm)))
    score += 10
  if (year && video.year && year.trim() === video.year.trim())
    score += 15

  // 季一致性（基于原始片名，清洗前提取）
  const targetSeason = seasonMarkerOf(title)
  const candSeason = seasonMarkerOf(video.name)
  if (targetSeason != null) {
    if (candSeason == null) {
      // 目标是第 N 季（N>1），候选是无季标记的基础作：CMS 基础作一般是第一季/全季，错季风险高。
      // 目标本身是第一季时基础作大概率就是同一季，不罚。
      if (targetSeason > 1)
        score -= 20
    }
    else if (candSeason !== targetSeason) {
      score -= 30
    }
    else {
      score += 5
    }
  }
  else if (candSeason != null) {
    // 目标无季标记，候选带季：可能是同一部（目标省略了季数），轻度降权即可
    score -= 10
  }
  return score
}

/**
 * 聚合搜索候选的统一打分管线（换源/接管共用的唯一实现）：
 * filter 片名非空 → scoreVideoMatch → score>0 过滤 → 站点片对去重 → 分数降序 → 截断。
 * 泛型保留调用方的条目形状（桌面带完整 video 对象、插件扁平候选），返回 items & { score }。
 * 此前是 desktop searchAlternatives 与插件 autoSelect.absorb 的手抄两份，细节已漂移
 * （excludeSiteId / 去重键差异）——2026-10-25 收编，改打分规则只动这里。
 */
export interface RankSearchHitInput {
  siteId: string
  video: Pick<CmsVideo, 'id' | 'name' | 'year' | 'originName'>
}

export function rankSearchHits<K extends RankSearchHitInput>(
  keyword: string,
  items: K[],
  opts?: { excludeSiteId?: string, year?: string, limit?: number },
): Array<K & { score: number }> {
  const title = keyword?.trim()
  if (!title)
    return []
  const seen = new Set<string>()
  return items
    .filter(item => item.video?.name && item.siteId !== opts?.excludeSiteId)
    .map(item => ({
      ...item,
      score: scoreVideoMatch(title, item.video, opts?.year),
    }))
    .filter(c => c.score > 0)
    .filter((c) => {
      const key = `${c.siteId}|${c.video.id}`
      if (seen.has(key))
        return false
      seen.add(key)
      return true
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, opts?.limit ?? Number.POSITIVE_INFINITY)
}

/** 集号指纹：抽集名里的数字段拼接并去掉前导零（「第03集」→「2」归一为「2」），跨站零填充差异对齐；无数字返回空串。 */
function episodeNumberKey(name: string): string {
  const digits = name.match(/\d+/g)
  if (!digits)
    return ''
  return digits.join('').replace(/^0+(?=\d)/, '')
}

/** 候选稳定键：选中态/测速结果都绑它，绑数组下标会在测速重排后指错源。 */
export function candidateKey(c: Pick<SourceSwitchCandidate, 'siteId' | 'video'>): string {
  return `${c.siteId}|${c.video.id}`
}

/** 测速结果：ok = 详情接口在时限内返回；ms = 耗时；episodes = 智能默认线路的集数。 */
export interface CandidateMeasure {
  ok: boolean
  ms?: number
  episodes?: number
  error?: string
  /** 智能默认线路第一集的播放地址（画质探测复用测速已拉的详情，不重复请求）。 */
  playUrl?: string
  /** 测速顺手拉到的详情：点击切换时透传给 loadSwitchTarget 复用，省一轮重复请求。 */
  detail?: CmsVideoDetail
}

/**
 * 并发测速（批次 C）：对候选逐个 `getVideoDetail` 计时（LibreTV 同口径——详情接口
 * 耗时即「这个源现在好不好使」）。并发限 4（parallelWithLimit，core 既有原语），
 * signal 中止后已结算的照常返回。失败候选仍保留（换源宁滥勿缺），面板标「测速未通过，仍可尝试」。
 */
async function measureCandidatesImpl(
  candidates: SourceSwitchCandidate[],
  opts: { concurrency?: number, signal?: AbortSignal } = {},
): Promise<Map<string, CandidateMeasure>> {
  const results = new Map<string, CandidateMeasure>()
  if (!candidates.length) return results
  const { getAdapter } = useSource()
  await parallelWithLimit(
    candidates,
    opts.concurrency ?? 4,
    async (c) => {
      if (opts.signal?.aborted) return
      const start = Date.now()
      const adapter = getAdapter(c.siteId)
      if (!adapter?.capabilities.detail || !adapter.getVideoDetail) {
        results.set(candidateKey(c), { ok: false, error: '该源不支持详情' })
        return
      }
      try {
        const detail = await adapter.getVideoDetail(c.video.id)
        if (opts.signal?.aborted) return
        const line = detail?.playUrls?.[pickPreferredFlagIndex(detail.playUrls)] ?? []
        const eps = line.length
        if (!detail || eps === 0) {
          results.set(candidateKey(c), { ok: false, ms: Date.now() - start, error: '没有可用集数', episodes: eps })
          return
        }
        const raw = String(line[0] ?? '')
        results.set(candidateKey(c), {
          ok: true,
          ms: Date.now() - start,
          episodes: eps,
          playUrl: episodeUrlOf(raw),
          detail,
        })
      }
      catch (e: any) {
        if (opts.signal?.aborted) return
        results.set(candidateKey(c), { ok: false, ms: Date.now() - start, error: e?.message || '请求失败' })
      }
    },
  )
  return results
}

/**
 * 测速排序（纯函数，面板消费）：
 * 1. ok 按耗时升序（快源在前）；ok 但无 ms 的当无穷大兜底；
 * 2. 测速失败但有集数的垫底（详情拿不到耗时但确认有货，仍可切）；
 * 3. 无结果/无集数的最后（没测过 speed 排序保持原匹配分序）。
 */
export function sortCandidatesBySpeed(
  candidates: SourceSwitchCandidate[],
  measures: Map<string, CandidateMeasure>,
): SourceSwitchCandidate[] {
  return [...candidates].sort((a, b) => {
    const ma = measures.get(candidateKey(a))
    const mb = measures.get(candidateKey(b))
    const rankOf = (m?: CandidateMeasure): number => {
      if (m?.ok) return 0
      if (m && (m.episodes ?? 0) > 0) return 1
      return 2
    }
    const ra = rankOf(ma)
    const rb = rankOf(mb)
    if (ra !== rb) return ra - rb
    if (ra === 0) return (ma?.ms ?? 99_999) - (mb?.ms ?? 99_999)
    return 0
  })
}

export function useSourceSwitch() {
  const { getAdapter } = useSource()
  const { crossSourceSearch } = useFilm()

  /**
   * 跨启用站搜同款：复用 crossSourceSearch（逐源死线 + 多页抓取），
   * 打分过滤 0 分、按分数降序、每站每片去重。
   * 相关性过滤显式关（relevance: 'off'）：换源宁滥勿缺——搜索侧「宁空勿错」的口径
   * 会把「同名但带季数/年份后缀」的候选滤掉，换源场景靠下方打分器兜底排序更安全。
   */
  async function searchAlternatives(opts: {
    title: string
    year?: string
    excludeSiteId?: string
    limit?: number
    /** 批次 E：桌面侧落搜索健康阶梯（shared 默认零记录） */
    recordHealth?: (outcomes: import('./useFilm').SourceSearchOutcome[]) => void
    /** 批次 E：桌面侧过滤搜索自动停用源（mobile/TV 不传） */
    siteFilter?: (site: { id: string, name: string, type: string }) => boolean
  }): Promise<SourceSwitchCandidate[]> {
    const title = opts.title?.trim()
    if (!title)
      return []
    const hits = await crossSourceSearch(title, {
      relevance: 'off',
      ...(opts.recordHealth ? { recordHealth: opts.recordHealth } : {}),
      ...(opts.siteFilter ? { siteFilter: opts.siteFilter } : {}),
    })
    // 打分管线唯一实现 rankSearchHits（桌面/插件共用，改打分规则勿在此处回填）
    return rankSearchHits(
      title,
      hits.map(h => ({ siteId: h.sourceId, siteName: h.source, video: h.video })),
      { excludeSiteId: opts.excludeSiteId, year: opts.year, limit: opts.limit ?? 12 },
    )
  }

  /**
   * 加载候选站详情并对齐集数：集名精确相等 → 集号指纹相等 → 沿用下标（越界钳到最后一集）。
   * 任何一步不可用（站点无 detail 能力 / 详情为空 / 无集 / 请求失败）返回 null，调用方提示换源失败。
   */
  async function loadSwitchTarget(
    candidate: SourceSwitchCandidate,
    currentEpisode?: SourceSwitchEpisodeRef,
    /** 面板测速已拉过的详情：命中即跳过重新请求（慢源省 1-5s）；缺失回退重新拉取。 */
    preloadedDetail?: CmsVideoDetail,
  ): Promise<SourceSwitchTarget | null> {
    const adapter = getAdapter(candidate.siteId)
    if (!adapter?.capabilities.detail || !adapter.getVideoDetail)
      return null
    let detail: CmsVideoDetail | null = preloadedDetail ?? null
    if (!detail) {
      try {
        detail = await adapter.getVideoDetail(candidate.video.id)
      }
      catch {
        return null
      }
    }
    const playUrls = detail?.playUrls || []
    const flagIndex = pickPreferredFlagIndex(playUrls)
    const eps = playUrls[flagIndex] || []
    if (!detail || !eps.length)
      return null

    const parsed = eps.map((raw, i) => parseEpisodeEntry(raw, `第${i + 1}集`))

    let episodeIndex = currentEpisode
      ? Math.min(Math.max(currentEpisode.index, 0), parsed.length - 1)
      : 0
    if (currentEpisode?.name) {
      const want = currentEpisode.name.trim()
      const byName = parsed.findIndex(e => e.name.trim() === want)
      if (byName >= 0) {
        episodeIndex = byName
      }
      else {
        const key = episodeNumberKey(want)
        if (key) {
          const byNum = parsed.findIndex(e => episodeNumberKey(e.name) === key)
          if (byNum >= 0)
            episodeIndex = byNum
        }
      }
    }

    return {
      siteId: candidate.siteId,
      siteName: candidate.siteName,
      detail,
      flagIndex,
      episodeIndex,
      episodeName: parsed[episodeIndex].name,
    }
  }

  // measureCandidatesImpl 是上下文无关的模块函数，直接透传（searchAlternatives/loadSwitchTarget 才吃 composable 上下文）
  return { searchAlternatives, measureCandidates: measureCandidatesImpl, loadSwitchTarget }
}
