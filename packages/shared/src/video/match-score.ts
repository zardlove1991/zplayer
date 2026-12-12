// packages/shared/src/video/match-score.ts
// 片名匹配打分 + 聚合搜索候选排序（从 video/composables/useSourceSwitch.ts 搬出）。
// 原位置保留 re-export（Detail.vue / Player.vue / 浏览器插件在用）。
// 依赖只有 utils/tmdb-keyword 与 adapters/types，零 barrel / 零 store / 零副作用，可进 cli-kit。

import { cleanTmdbKeyword, tmdbNormName } from './utils/tmdb-keyword'
import type { CmsVideo } from './adapters/types'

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
