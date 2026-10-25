// 识别层（纯函数，单测主战场）：URL + 页面标题 → { 剧名, 集数, 置信度 }。
// 两条路径：四大 VIP 站内置规则（high）+ 通用标题启发式（medium，需「剧名+集数」模式，
// 无集数形态不认——防任意文章页误报；电影页在通用站批2 不识别属已知边界）。
// normalizeTitle（shared）负责剥噪声/季号，本层只做站点规则与集数提取。
// 深路径导入而非 video barrel：content script 是 classic script，barrel 会把 SW 也在用的
// adapter 模块拆成共享 chunk、泄漏顶层 import 语句进 content script（Chrome 直接 SyntaxError 静默失败）。
// normalizeTitle 已加进 shared exports 子路径（./video/utils/title-normalize）。
import { normalizeTitle } from '@zplayer/shared/video/utils/title-normalize'

export interface Recognition {
  /** 去噪后的搜索关键词（normalizeTitle.title，已小写折叠空白） */
  title: string
  season: number
  episode?: number
  confidence: 'high' | 'medium'
  siteHint?: 'iqiyi' | 'qq' | 'youku' | 'mgtv'
}

interface SiteRule {
  hint: NonNullable<Recognition['siteHint']>
  /** URL 路径形态（剧集/正片页）。注意优酷 id 含 '='，\w 不覆盖 */
  urlRe: RegExp
}

// 四大 VIP 站：URL 只圈「正片页」，列表/首页不认
const SITE_RULES: SiteRule[] = [
  { hint: 'iqiyi', urlRe: /^https?:\/\/www\.iqiyi\.com\/[va]_[\w]+\.html/ },
  { hint: 'qq', urlRe: /^https?:\/\/v\.qq\.com\/x\/cover\/[\w/]+\.html/ },
  { hint: 'youku', urlRe: /^https?:\/\/v\.youku\.com\/v_show\/id_[\w=]+\.html/ },
  { hint: 'mgtv', urlRe: /^https?:\/\/www\.mgtv\.com\/b\/\d+\/\d+\.html/ },
]

/** 集数形态：第12集/第12期/第12话/第12回、更新至12集（取当前集）、S01E05、EP05 */
const EPISODE_PATTERNS: RegExp[] = [
  /第\s*(\d{1,4})\s*[集期话回]/,
  /更新至\s*(\d{1,4})\s*[集期话回]/,
  /\bS\d{1,2}\s*E\s*(\d{1,3})\b/i,
  /\bEP?\s*(\d{1,3})\b/i,
]

export function extractEpisode(text: string): number | undefined {
  for (const re of EPISODE_PATTERNS) {
    const m = text.match(re)
    if (m) {
      const n = Number(m[1])
      if (Number.isInteger(n) && n > 0) return n
    }
  }
  return undefined
}

/**
 * 标题清噪。
 * 站点页标题常带多层尾部垃圾（「剧名第6集-高清全集在线观看-爱奇艺」）——后缀锚定剥不净，
 * 站点规则命中时直接取首个分隔段（剧名含连字符的英文标题会被截，VIP 站中文标题为主，可接受）。
 * 通用站不切首段（防误切剧名内连字符），只剥明确的「在线观看/在线播放」类后缀。
 * 「国语版」等复合词 normalizeTitle 只剥「国语」剩「版」——此处先行整词剥掉。
 */
function stripTitleJunk(title: string, rule?: SiteRule): string {
  let s = title.replace(/(?:国语|粤语|日语)版/g, '')
  if (rule) {
    const seg = s.split(/\s*[-_|｜－]\s*/)[0]?.trim()
    if (seg) s = seg
  }
  else {
    s = s.replace(/\s*[-_－]\s*(?:在线观看|在线播放|免费观看|全集观看)[\s\S]*$/, '')
  }
  return s
}

/**
 * 识别入口。
 * @param url location.href
 * @param docTitle document.title（SPA 路由后由调用方重读）
 */
export function recognize(url: string, docTitle: string): Recognition | null {
  const rule = SITE_RULES.find(r => r.urlRe.test(url))
  const rawTitle = (docTitle || '').trim()
  if (!rawTitle) return null

  const cleaned = stripTitleJunk(rawTitle, rule)
  const episode = extractEpisode(cleaned)
  const normalized = normalizeTitle(cleaned)

  if (rule) {
    // 四站规则：正片页 URL 即高置信（标题拿不到剧名也回退整标题归一化）
    return {
      title: normalized.title || rawTitle,
      season: normalized.season,
      episode,
      confidence: 'high',
      siteHint: rule.hint,
    }
  }

  // 通用启发式：必须有「剧名 + 集数」模式（无集数不认，防文章页误报）
  if (!episode) return null
  if (!normalized.title || normalized.title.length < 2) return null
  return {
    title: normalized.title,
    season: normalized.season,
    episode,
    confidence: 'medium',
  }
}

// ---------- 结构化元数据增强（批5）：JSON-LD / og: / meta 抓剧名·集数 ----------
// 站点 SSR 常把准确剧名写进结构化数据（比 document.title 干净——无「-在线观看-站名」
// 尾巴、无运营文案）。元数据识别只做**增强**：document.title 启发式命中的置信度/标题
// 不动，仅当启发式完全不命中（浮条都不出现的页）时用元数据兜底——防元数据被站点
// 运营位污染后反而覆盖更准的标题推断。

interface PageMetaInput {
  jsonLd?: string[]
  ogTitle?: string
  ogSiteName?: string
  metaDescription?: string
}

interface MetaCandidate {
  name: string
  episode?: number
  /** 来自结构化数据（VideoEpisode/TVSeries schema）时更高——集数是站点显式标的 */
  episodeAuthoritative: boolean
}

/** VideoEpisode schema：name「第N集」或 episodeNumber 直给，partOfSeries.name 是剧名 */
function fromVideoEpisodeLd(node: Record<string, unknown>): MetaCandidate | null {
  const name = typeof node.name === 'string' ? node.name : ''
  const seriesName = node.partOfSeries && typeof node.partOfSeries === 'object'
    ? String((node.partOfSeries as Record<string, unknown>).name ?? '')
    : ''
  const epFromNumber = Number(node.episodeNumber)
  if (!seriesName) return null
  return {
    name: seriesName,
    episode: Number.isInteger(epFromNumber) && epFromNumber > 0 ? epFromNumber : extractEpisode(name),
    episodeAuthoritative: Number.isInteger(epFromNumber) && epFromNumber > 0,
  }
}

/** TVSeries/Clip 等：只有剧名，集数缺省（比 title 干净即有价值） */
function fromSeriesLd(node: Record<string, unknown>): MetaCandidate | null {
  const name = typeof node.name === 'string' ? node.name : ''
  if (!name) return null
  return { name, episodeAuthoritative: false }
}

/** og:title「剧名 第N集」/ description 里的集数——低权威，只补剧名 */
function fromOgMeta(input: PageMetaInput): MetaCandidate | null {
  const og = (input.ogTitle || '').trim()
  if (!og) return null
  // og:title 常含「第N集」但站点质量参差——剧名按首个分隔段保守取
  const name = og.split(/\s*[-_|｜]\s*/)[0]?.trim() || og
  return { name, episode: extractEpisode(og), episodeAuthoritative: false }
}

/**
 * 元数据兜底识别（recognize 未命中时调用）：JSON-LD VideoEpisode > TVSeries > og:title。
 * 返回 Recognition（confidence: medium——结构化数据也只当启发式同级，不冒充 high）。
 */
export function recognizeFromMeta(url: string, input: PageMetaInput): Recognition | null {
  // 四大 VIP 站已有 high 置信规则，不掺和元数据
  if (SITE_RULES.some(r => r.urlRe.test(url))) return null

  let best: MetaCandidate | null = null
  for (const raw of input.jsonLd ?? []) {
    try {
      const parsed = JSON.parse(raw)
      const nodes = Array.isArray(parsed) ? parsed : [parsed, ...(Array.isArray(parsed?.['@graph']) ? parsed['@graph'] : [])]
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue
        const type = String(node['@type'] ?? '')
        if (/VideoEpisode|TVEpisode/i.test(type)) {
          const cand = fromVideoEpisodeLd(node)
          if (cand?.name) { best = cand; break }
        }
      }
      if (best) break
    }
    catch { /* 非法 JSON-LD 跳过 */ }
  }
  if (!best) {
    for (const raw of input.jsonLd ?? []) {
      try {
        const parsed = JSON.parse(raw)
        const nodes = Array.isArray(parsed) ? parsed : [parsed, ...(Array.isArray(parsed?.['@graph']) ? parsed['@graph'] : [])]
        for (const node of nodes) {
          if (!node || typeof node !== 'object') continue
          const type = String(node['@type'] ?? '')
          if (/TVSeries|Movie|VideoObject/i.test(type)) {
            const cand = fromSeriesLd(node)
            if (cand) { best = cand; break }
          }
        }
        if (best) break
      }
      catch { /* 二轮同样跳过 */ }
    }
  }
  // og 兜底/补集：无 best 时整体替代；有 best（如 TVSeries）但无权威集数时补 og 的集数
  const og = fromOgMeta(input)
  if (!best) best = og
  else if (!best.episodeAuthoritative && !best.episode && og?.episode) best.episode = og.episode
  if (!best || !best.name) return null

  const normalized = normalizeTitle(best.name)
  if (!normalized.title || normalized.title.length < 2) return null
  // 无集数不认（与通用启发式同门槛，防文章页/运营页误报）；
  // 兜底链 = 上游候选自带（VideoEpisode episodeNumber / og 已补入 best.episode）
  // → 剧名/描述启发式提取
  const episode = best.episodeAuthoritative
    ? best.episode
    : best.episode ?? extractEpisode(best.name) ?? extractEpisode(input.metaDescription || '')
  if (!episode) return null
  return {
    title: normalized.title,
    season: normalized.season,
    episode,
    confidence: 'medium',
  }
}
