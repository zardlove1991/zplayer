// 跨源搜索相关性过滤（批次 B，对标 LibreTV src/lib/cms-parser.ts:174-285）。
//
// 源站分词 / OR 模糊搜索会返回一堆无关片名（搜「摔跤吧！爸爸」返回「爸爸XXX」），
// 这层负责「宁空勿错」的相关性判定 + 精确优先排序。
//
// 命名边界（AGENTS 已登记为刻意差异，勿合并）：
// - 本文件 normalizeSearchTitle：搜索匹配口径（去空白/标点/符号 + 小写，跨标点差异匹配）
// - title-normalize.ts::normalizeTitle：intro-skip 的片名归一（剥噪声词 + 提季，输出 store key）
// - tmdb.ts::cleanTmdbKeyword：TMDB 搜索关键词清洗
// 三者用途不同，函数签名与语义都不一样，合并只会互相污染。

/** 归一化标题/关键词：去空白、标点与符号，转小写（源站存「摔跤吧!爸爸」用户搜「摔跤吧！爸爸」也能命中）。 */
export function normalizeSearchTitle(s: string): string {
  return s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
}

/**
 * 仅将独立数字或明确的「第 N 季」后缀作为季数别名。
 *
 * `bareNeedsSpace` 区分两侧（不对称是刻意设计）：
 * - 查询侧传 false：用户习惯直接输入「庆余年2」，数字前没有空格也得认成季数；
 * - 标题侧保持 true：必须有空格，避免把片名自带的数字（「电影2」）误判成第二季。
 *
 * `allowAnnotations`（标题侧）：「第二季」后跟任意附注（粤语/预告片/【影视解说】）都算显式季标记。
 */
export function parseSeasonSuffix(
  title: string,
  allowAnnotations = false,
  bareNeedsSpace = true,
): { base: string, season: number, explicit: boolean } | undefined {
  const explicitPattern = allowAnnotations
    ? /^(.*?)\s*第\s*([1-9]\d?|[一二两三四五六七八九十]{1,3})\s*季.*$/u
    : /^(.*?)\s*第\s*([1-9]\d?|[一二两三四五六七八九十]{1,3})\s*季$/u
  const explicit = title.trim().match(explicitPattern)
  const bare = title.trim().match(bareNeedsSpace ? /^(.*?)\s+([1-9]\d?)$/u : /^(.*?)\s*([1-9]\d?)$/u)
  const match = explicit ?? bare
  if (!match || !normalizeSearchTitle(match[1]!))
    return undefined
  const value = match[2]!
  const digits = '零一二三四五六七八九'
  let season = Number(value)
  if (!Number.isFinite(season)) {
    const chinese = value.replace('两', '二')
    if (/^[一二三四五六七八九]$/u.test(chinese)) {
      season = digits.indexOf(chinese)
    }
    else if (/^[一二三四五六七八九]?十[一二三四五六七八九]?$/u.test(chinese)) {
      const [tens, units] = chinese.split('十')
      season = (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0)
    }
  }
  if (!Number.isFinite(season))
    return undefined
  return { base: match[1]!, season, explicit: Boolean(explicit) }
}

/** 数字必须完整命中，避免第 2 季误匹配 12 或 20（「2」不得命中「第12集」里的「12」）。 */
function includesKeyword(title: string, keyword: string): boolean {
  if (!title || !keyword)
    return false
  let index = title.indexOf(keyword)
  while (index >= 0) {
    const before = title[index - 1] ?? ''
    const after = title[index + keyword.length] ?? ''
    if ((!/^\d/u.test(keyword) || !/\d/u.test(before)) && (!/\d$/u.test(keyword) || !/\d/u.test(after)))
      return true
    index = title.indexOf(keyword, index + 1)
  }
  return false
}

/**
 * 关键词只解析一次：同一查询要对几百上千条结果过滤，
 * 归一化、季数解析、分词对每条都相同，没必要重复算。
 */
export interface PreparedSearchQuery {
  normalized: string
  season?: { base: string, season: number, explicit: boolean }
  tokens: string[]
}

export function prepareSearchQuery(wd: string): PreparedSearchQuery | undefined {
  const normalized = normalizeSearchTitle(wd)
  if (!normalized)
    return undefined
  return {
    normalized,
    // 查询侧允许「庆余年2」这种无空格写法
    season: parseSeasonSuffix(wd, false, false),
    tokens: wd.trim().split(/\s+/).map(normalizeSearchTitle).filter(Boolean),
  }
}

function matchesPrepared(nName: string, query: PreparedSearchQuery): boolean {
  if (includesKeyword(nName, query.normalized))
    return true
  return query.tokens.length > 1 && query.tokens.every(token => includesKeyword(nName, token))
}

function isRelevantPrepared(name: string, query: PreparedSearchQuery): boolean {
  const nName = normalizeSearchTitle(name)
  if (!nName)
    return false
  const titleSeason = parseSeasonSuffix(name, true)
  if (query.season && titleSeason) {
    if (query.season.season !== titleSeason.season)
      return false
    // 任一侧是显式「第N季」时，base 也要匹配（防「A 第二季」匹配「B 第二季」）
    if (query.season.explicit || titleSeason.explicit) {
      const baseQuery = prepareSearchQuery(query.season.base)
      if (baseQuery)
        return matchesPrepared(normalizeSearchTitle(titleSeason.base), baseQuery)
    }
  }
  return matchesPrepared(nName, query)
}

/**
 * 忽略标点和大小写，多词查询要求每个词都命中（AND）。
 * 独立的末尾数字也可匹配明确的中文季数后缀；标题内部的数字与四位年份不作为季数别名。
 * 空关键词视为相关（保持原列表，调用方负责空态）。
 */
export function isSearchRelevant(name: string, wd: string): boolean {
  const query = prepareSearchQuery(wd)
  if (!query)
    return true
  return isRelevantPrepared(name, query)
}

/**
 * 丢弃无关结果；**宁空勿错**——即使全部不相关，也绝不回退源站的原始目录
 * （换源链不走这里：换源宁滥勿缺，有自己的打分器兜底）。
 */
export function filterRelevantResults<T extends { name?: string }>(items: T[], wd: string): T[] {
  const query = prepareSearchQuery(wd)
  if (!query)
    return items
  return items.filter(item => isRelevantPrepared(item.name || '', query))
}

/**
 * 聚合排序（稳定可复现）：精确命中（忽略标点差异）最前 → 片名（zh 排序）→ 源名。
 * Array#sort 在 ES2019+ 保证稳定，同键条目保持源站返回序。
 */
export function sortSearchResults<T extends { source?: string, video?: { name?: string }, name?: string }>(
  items: T[],
  wd: string,
): T[] {
  const exact = normalizeSearchTitle(wd)
  const nameOf = (item: T): string => item.video?.name || item.name || ''
  return [...items].sort((a, b) => {
    const aExact = normalizeSearchTitle(nameOf(a)) === exact ? 0 : 1
    const bExact = normalizeSearchTitle(nameOf(b)) === exact ? 0 : 1
    if (aExact !== bExact)
      return aExact - bExact
    const nameCompare = nameOf(a).localeCompare(nameOf(b), 'zh-Hans-CN')
    if (nameCompare !== 0)
      return nameCompare
    return (a.source || '').localeCompare(b.source || '', 'zh-Hans-CN')
  })
}
