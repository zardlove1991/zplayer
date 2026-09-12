// packages/shared/src/video/bangumi-schedule.ts
// 每周放送表（anical.cn 同类体验的数据层）：bangumi-data 社区季度番剧数据集（jsdelivr CDN 分发），
// 提供「每部动画周几几点更新」。CMS 协议给不出未来排期（updates.ts 只能做事后集数检测），
// 本模块补事前排期：解析数据集的 R/<首播UTC>/P<N>D 周更声明（RFC-ish RRULE），
// 再用标题匹配把收藏/历史里的剧对到放送条目上。
// 数据全量 ~7MB（gzip 传输 ~1.3MB），懒加载 + 24h 内存缓存；失败只影响每周放送视图，不碰更新日历主功能。

import { useHttpClient, proxyUrl } from '@zplayer/shared/core'
import { normalizeTitle } from './utils/title-normalize'

/** bangumi-data 数据集（npm dist，jsdelivr 国内可达、免 key 免登录；版本锚 0.3 大版本） */
export const BANGUMI_DATA_URL = 'https://cdn.jsdelivr.net/npm/bangumi-data@0.3/dist/data.json'
/** 数据集内存缓存 TTL：季度排期变化低频，24h 足够 */
export const SCHEDULE_CACHE_TTL = 24 * 60 * 60 * 1000
/** 远期档期边界：首播在 now+30d 之后不进「每周放送」（还没开播的排期噪音大） */
const ON_AIR_FORWARD_MS = 30 * 24 * 60 * 60 * 1000
/** 已完结判定宽限：end 落在过去 2 天内仍显示（最后一集当天还能提醒） */
const END_GRACE_MS = 2 * 24 * 60 * 60 * 1000

export interface BangumiDataItem {
  title?: string
  titleTranslate?: Record<string, string[]>
  type?: string
  begin?: string
  /** 周更声明：`R/<ISO>/P7D`（每 7 天重复）；空串 = 无固定放送表（网飞类整季投放） */
  broadcast?: string
  end?: string | null
}

export interface ScheduleItem {
  /** 展示名（zh-Hans 优先，回退原题） */
  title: string
  /** 首播 UTC 毫秒 */
  beginMs: number
  /** 每周放送星期，1=周一 … 7=周日（Asia/Shanghai） */
  weekday: number
  /** 放送时刻 'HH:mm'（Asia/Shanghai） */
  time: string
  /** 更新间隔天数（数据集基本都是 7） */
  intervalDays: number
}

export interface WeeklyIndex {
  builtAt: number
  /** 折叠后的 `标题|sN` key → 放送条目（精确匹配） */
  byKey: Map<string, ScheduleItem>
  /** 在播条目 + 折叠主标题（模糊包含匹配用） */
  fuzzy: Array<{ key: string, item: ScheduleItem }>
}

// ---- 安全守卫：数据集 URL 是常量，但按服务端出网规范仍校验（仅 https + 公网 host）----

const PRIVATE_HOST_RE = /^(localhost|.*\.localhost|.*\.local|.*\.internal|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[::1?\]|::1|\[fc|\[fd)/i

export function isSafePublicHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:') return false
    const h = u.hostname.toLowerCase()
    if (PRIVATE_HOST_RE.test(h)) return false
    // 172.16.0.0/12
    const m = h.match(/^172\.(\d+)\./)
    if (m) {
      const second = Number(m[1])
      if (second >= 16 && second <= 31) return false
    }
    // 100.64.0.0/10（CGNAT）
    const c = h.match(/^100\.(\d+)\./)
    if (c) {
      const second = Number(c[1])
      if (second >= 64 && second <= 127) return false
    }
    return true
  }
  catch {
    return false
  }
}

// ---- 数据集字段解析 ----

/** 解析 `R/<ISO>/P<N>D` 周更声明 → { beginMs, intervalDays }；无法解析返回 null */
export function parseWeeklyBroadcast(item: Pick<BangumiDataItem, 'broadcast' | 'begin'>): { beginMs: number, intervalDays: number } | null {
  const b = (item.broadcast ?? '').trim()
  if (!b) return null
  const m = b.match(/^R\/(.+)\/P(\d+)D$/)
  if (!m) return null
  const beginMs = Date.parse(m[1])
  if (!Number.isFinite(beginMs)) return null
  const intervalDays = Number(m[2])
  if (!Number.isInteger(intervalDays) || intervalDays <= 0) return null
  return { beginMs, intervalDays }
}

/**
 * UTC 首播时刻 → Asia/Shanghai 的星期/时刻（中国无夏令时，固定 +8h 后取 UTC 字段，可测性强）。
 * 例：2026-09-04T16:00:00Z（= 北京 09-05 00:00）→ { weekday: 6, time: '00:00' }
 */
export function cnWeekdayTime(beginMs: number): { weekday: number, time: string } {
  const d = new Date(beginMs + 8 * 60 * 60 * 1000)
  const weekday = d.getUTCDay() === 0 ? 7 : d.getUTCDay()
  const p = (n: number) => String(n).padStart(2, '0')
  return { weekday, time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` }
}

// ---- 标题折叠与匹配 ----

/**
 * 匹配 key：normalizeTitle 去噪提季后再折叠掉全部标点/空白，
 * 让「败犬女主太多了 第二季」与「败犬女主太多了！第二季」同 key。
 * 先把全角 ASCII（！８Ａ）折成半角——normalizeTitle 的季号/数字正则只认半角，
 * CMS 标题常见「第２季」「怪兽８号」这类全角写法。
 */
function foldTitleKey(raw: string): string {
  const half = raw.replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
  const n = normalizeTitle(half)
  const folded = n.title.replace(/[^\p{L}\p{N}]+/gu, '')
  return folded ? `${folded}|s${n.season}` : ''
}

/** 展示名：zh-Hans 优先，其次 zh-Hant，回退原题 */
function displayTitle(item: BangumiDataItem): string {
  return item.titleTranslate?.['zh-Hans']?.[0] || item.titleTranslate?.['zh-Hant']?.[0] || item.title || ''
}

/** 在播周更条目判定 + 索引构建（纯函数，可测）。同 key 多条时取首播离 now 最近的一条。 */
export function buildWeeklyIndex(items: BangumiDataItem[], now: number): WeeklyIndex {
  const byKey = new Map<string, ScheduleItem>()
  const fuzzy: Array<{ key: string, item: ScheduleItem }> = []
  const forwardEdge = now + ON_AIR_FORWARD_MS

  for (const item of items) {
    const parsed = parseWeeklyBroadcast(item)
    if (!parsed) continue
    // 远期未开播档期不进；begin 太老不排除——end=null 的长寿周更番（柯南/海贼王级，
    // begin 是几十年前）正是每周放送的核心价值，是否连载以数据集 end 字段为准
    if (parsed.beginMs > forwardEdge) continue
    if (item.end) {
      const endMs = Date.parse(item.end)
      // end 已过宽限期 → 已完结，不进「每周放送」
      if (Number.isFinite(endMs) && endMs < now - END_GRACE_MS) continue
    }
    const { weekday, time } = cnWeekdayTime(parsed.beginMs)
    const schedule: ScheduleItem = {
      title: displayTitle(item),
      beginMs: parsed.beginMs,
      weekday,
      time,
      intervalDays: parsed.intervalDays,
    }
    const keys = new Set<string>()
    if (item.title) keys.add(foldTitleKey(item.title))
    for (const lang of ['zh-Hans', 'zh-Hant']) {
      for (const t of item.titleTranslate?.[lang] ?? []) keys.add(foldTitleKey(t))
    }
    keys.delete('')
    for (const key of keys) {
      const prev = byKey.get(key)
      if (!prev || Math.abs(schedule.beginMs - now) < Math.abs(prev.beginMs - now)) {
        byKey.set(key, schedule)
        fuzzy.push({ key, item: schedule })
      }
    }
  }
  return { builtAt: now, byKey, fuzzy }
}

/**
 * 标题 → 放送条目。先精确（折叠 key），再模糊包含（折叠主标题双向包含，短边 ≥4 字防误伤；
 * 多个命中取首播离 now 最近）。匹配不到返回 null（宁缺毋滥，不展示错误排期）。
 */
export function matchSchedule(index: WeeklyIndex, name: string): ScheduleItem | null {
  const key = foldTitleKey(name)
  if (!key) return null
  const exact = index.byKey.get(key)
  if (exact) return exact

  const foldedMain = key.split('|')[0]
  if (foldedMain.length < 4) return null

  let best: ScheduleItem | null = null
  for (const { key: itemKey, item } of index.fuzzy) {
    const itemMain = itemKey.split('|')[0]
    if (itemMain.length < 4) continue
    if (!itemMain.includes(foldedMain) && !foldedMain.includes(itemMain)) continue
    if (!best || Math.abs(item.beginMs - index.builtAt) < Math.abs(best.beginMs - index.builtAt)) best = item
  }
  return best
}

// ---- 拉取 + 缓存（模块级，进程内共享）----

let cache: { at: number, index: WeeklyIndex } | null = null
let inflight: Promise<WeeklyIndex> | null = null

async function fetchWeeklyIndex(now: number): Promise<WeeklyIndex> {
  if (!isSafePublicHttpUrl(BANGUMI_DATA_URL)) {
    throw new Error(`bangumi-data URL 未通过公网 https 校验: ${BANGUMI_DATA_URL}`)
  }
  // 7MB 大响应，超时给足 45s（渲染层 fetch 默认 12s 不够慢网）
  const resp = await useHttpClient().request<{ items?: BangumiDataItem[] }>({
    url: proxyUrl(BANGUMI_DATA_URL),
    method: 'GET',
    timeout: 45_000,
  })
  if (resp.statusCode < 200 || resp.statusCode >= 300) {
    throw new Error(`bangumi-data 拉取失败 HTTP ${resp.statusCode}`)
  }
  const items = Array.isArray(resp.data?.items) ? resp.data.items : []
  if (!items.length) throw new Error('bangumi-data 数据为空（结构变更？）')
  return buildWeeklyIndex(items, now)
}

/**
 * 懒加载每周放送索引：24h 内存缓存 + in-flight 去重（日历浮层反复开关不重复拉 7MB）。
 * force=true 跳过缓存重拉（UI「重试」用）。失败上抛，由调用方决定降级展示。
 */
export async function loadWeeklySchedule(opts: { force?: boolean, now?: number } = {}): Promise<WeeklyIndex> {
  const now = opts.now ?? Date.now()
  if (!opts.force && cache && now - cache.at < SCHEDULE_CACHE_TTL) return cache.index
  if (inflight) return inflight
  inflight = fetchWeeklyIndex(now)
  try {
    const index = await inflight
    cache = { at: now, index }
    return index
  }
  catch (err) {
    // 重拉失败但手上有旧缓存 → 降级用旧数据（季度排期，陈旧几小时无感知），不把 UI 打成错误态；
    // cache.at 不上抛刷新，下次调用仍会自然重试
    if (cache) {
      console.warn('[bangumi-schedule] 刷新失败，降级使用过期缓存', err)
      return cache.index
    }
    throw err
  }
  finally {
    inflight = null
  }
}
