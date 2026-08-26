/**
 * LRTS adapter —— 懒人听书 (lrts.me / m.lrts.me) API。
 *
 * 设计原则：
 * - m.lrts.me 是 Nuxt SSR 站点，HTML 内嵌 `window.__NUXT__` 完整数据。
 *   adapter 拉 HTML → eval NUXT IIFE → 取 data[0] 字段（不需要 headless browser）。
 * - menuList[].path 是空字符串（SSR 不返回播放 URL），fetchPlayUrl 暂抛 Error 调研。
 * - 搜索是客户端 AJAX（SSR data[0] = {}），本期不做 searchShows 接口（adapter 留 TODO）。
 *
 * 本期实现（基于 docs/LRTS-INTEGRATION-SPEC.md §3）：
 * - fetchHomeFeed()  /  fetchCategories()  /  fetchRankList() —— 全 SSR 拉
 * - fetchShow(id) / fetchEpisodes(id) —— /book/<bookId> SSR 拉
 * - fetchPlayUrl() —— Error 占位（spec §1.3 调研未完成）
 *
 * 后续工作：接 LRTS 私有 API 拿单集播放 URL；接搜索 AJAX endpoint。
 */

import { AudioAdapterBase } from './base'
import type {
  AudioEpisode,
  AudioShow,
  ILrtsAdapter,
  LrtsBanner,
  LrtsBook,
  LrtsCategory,
  LrtsHomeFeed,
  LrtsSection,
} from '../types'
import { makeAudioId, parseAudioId } from '../types'

const LRTS_HOST = 'https://m.lrts.me'
const LRTS_USER_AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'

/** LRTS bookDetail → AudioShow。 */
function bookDetailToShow(detail: any): AudioShow {
  const id = makeAudioId('lrts', detail.id)
  // medium 推断：fatherTypeName === '有声小说' → audiobook；其他 → podcast
  const medium = detail.fatherTypeName === '有声小说' ? 'audiobook' : 'podcast'
  return {
    id,
    sourceKind: 'lrts',
    // LRTS 节目没有 feedUrl，audioUrl 通过 fetchPlayUrl 二次获取
    feedUrl: '',
    title: detail.name || '',
    author: [detail.author, detail.announcer].filter(Boolean).join(' · '),
    cover: detail.bestCover || detail.cover || '',
    description: detail.desc,
    category: detail.typeName || detail.fatherTypeName,
    medium,
    lastFetchedAt: Date.now(),
  }
}

/** LRTS menuList item → AudioEpisode。audioUrl 留空（fetchPlayUrl 二次拿）。 */
function menuItemToEpisode(item: any, showId: string): AudioEpisode | null {
  const id = String(item.sectionId || item.id || '')
  if (!id || !item.name) return null
  const lengthSec = Number(item.length) || undefined
  const sizeStr = item.size ? String(item.size) : undefined
  const sizeNum = sizeStr ? Number(sizeStr) : NaN
  return {
    id,
    showId,
    title: String(item.name),
    description: undefined,
    audioUrl: '',
    mimeType: 'audio/mpeg',
    size: Number.isFinite(sizeNum) && sizeNum > 0 ? sizeNum : undefined,
    durationSec: lengthSec,
    pubDate: item.lastModify ? Number(item.lastModify) : undefined,
    artwork: undefined,
    chaptersUrl: undefined,
  }
}

/** LRTS 排行 / 推荐书单 → LrtsBook（给首页 section 用）。*/
function rankBookToLrtsBook(b: any): LrtsBook {
  return {
    id: Number(b.id),
    name: String(b.name || ''),
    author: String(b.author || ''),
    announcer: b.announcer ? String(b.announcer) : undefined,
    cover: String(b.cover || ''),
    desc: b.desc ? String(b.desc) : undefined,
    length: Number(b.duration) || Number(b.length) || undefined,
    sections: Number(b.sections) || undefined,
    feeType: Number(b.feeType),
    cantListen: b.cantListen === 1 ? 1 : 0,
    cantDown: b.cantDown === 1 ? 1 : 0,
    appOnly: b.appOnly === 1 ? 1 : 0,
    typeId: Number(b.typeId) || undefined,
    typeName: b.typeName ? String(b.typeName) : undefined,
    fatherTypeId: Number(b.fatherTypeId) || undefined,
    fatherTypeName: b.fatherTypeName ? String(b.fatherTypeName) : undefined,
    plays: Number(b.plays) || undefined,
    download: Number(b.download) || undefined,
    score: Number(b.score) || undefined,
    commentCount: Number(b.commentCount) || undefined,
    lastUpdateTime: b.lastUpdateTime ? String(b.lastUpdateTime) : undefined,
    state: Number(b.state) || undefined,
  }
}

/** 把 showId (`lrts:bookId`) 切出 bookId。LRTS-only 入口。 */
function bookIdFromId(id: string): number {
  const parsed = parseAudioId(id)
  if (parsed?.kind !== 'lrts') {
    throw new Error(`LRTS adapter 收到非 lrts id：${id}`)
  }
  const n = Number(parsed.sourceId)
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`LRTS bookId 无效：${id}`)
  }
  return n
}

export class LrtsAdapter extends AudioAdapterBase implements IAudioAdapter, ILrtsAdapter {
  readonly sourceKind = 'lrts' as const

  /**
    拉 SSR HTML 并执行 NUXT IIFE 拿 data[0] 对象。
    Nuxt 2 SSR 模式：`window.__NUXT__=(function(...){return {...}})()` 形式打包。

    关键陷阱：NUXT IIFE 末尾带 `;`，包成 `new Function('return (' + iife + ')')` 会报 `Unexpected token ';'`
    （V8 解析 return 表达式时跟 IIFE 末尾 `;` 冲突）。改用 `var __r = iife; return __r;` 形式安全。
  */
  private async fetchNuxData(path: string): Promise<any> {
    const url = `${LRTS_HOST}${path}`
    const html = await this.fetchText(url, { 'User-Agent': LRTS_USER_AGENT })
    const m = html.match(/__NUXT__\s*=\s*(.*?)<\/script>/s)
    if (!m) throw new Error(`LRTS: ${path} 缺少 __NUXT__ payload`)
    try {
      return new Function(`var __r = ${m[1]}; return __r;`)()
    }
    catch (e: any) {
      throw new Error(`LRTS: ${path} NUXT IIFE 执行失败：${e?.message || '未知'}`)
    }
  }

  // ─── IAudioAdapter（RSS 兼容入口，LRTS 内部从 id 切 bookId） ──────────

  async fetchShow(id: string): Promise<AudioShow> {
    const bookId = bookIdFromId(id)
    const data = await this.fetchNuxData(`/book/${bookId}`)
    const detail = data?.data?.[0]?.bookDetail
    if (!detail || !detail.id) throw new Error(`LRTS: /book/${bookId} 缺少 bookDetail`)
    return bookDetailToShow(detail)
  }

  async fetchEpisodes(id: string): Promise<AudioEpisode[]> {
    const bookId = bookIdFromId(id)
    const data = await this.fetchNuxData(`/book/${bookId}`)
    const detail = data?.data?.[0]?.bookDetail
    const menuList = data?.data?.[0]?.menuList
    if (!detail) throw new Error(`LRTS: /book/${bookId} 缺少 bookDetail`)
    const showId = makeAudioId('lrts', detail.id)
    if (!Array.isArray(menuList)) return []
    const eps: AudioEpisode[] = []
    for (const item of menuList) {
      const ep = menuItemToEpisode(item, showId)
      if (ep) eps.push(ep)
    }
    return eps
  }

  // ─── ILrtsAdapter（LRTS 专用） ──────────

  async fetchHomeFeed(): Promise<LrtsHomeFeed> {
    const data = await this.fetchNuxData('/boutique/list')
    const d = data?.data?.[0] || {}
    const bannerList = Array.isArray(d.bannerList) ? d.bannerList : []
    const banners: LrtsBanner[] = bannerList.map((b: any) => ({
      bookId: Number(b.bookId || b.id),
      title: String(b.title || b.name || ''),
      image: String(b.image || b.cover || ''),
      link: b.link ? String(b.link) : undefined,
    }))
    // 限免 / 精选书列表（多种字段名，按实际命中取）
    const featuredSources = [
      d.limitedFreeList,
      d.recommendList,
      d.subTypeRecommendList,
    ].filter(Array.isArray)
    const featuredBooks: LrtsBook[] = []
    const seen = new Set<number>()
    for (const src of featuredSources) {
      for (const b of src as any[]) {
        const id = Number(b?.id)
        if (!Number.isFinite(id) || seen.has(id)) continue
        seen.add(id)
        featuredBooks.push(rankBookToLrtsBook(b))
      }
    }
    // 分组（按 subTypeId）。subTypeRecommendList 元素形如 `{ subTypeId, recommendList: [...] }`
    const sections: LrtsSection[] = []
    if (Array.isArray(d.subTypeRecommendList)) {
      for (const grp of d.subTypeRecommendList) {
        const categoryId = Number(grp?.subTypeId) || 0
        const title = String(grp?.title || grp?.name || '')
        const books = Array.isArray(grp?.recommendList)
          ? (grp.recommendList as any[]).map(rankBookToLrtsBook)
          : []
        if (books.length) sections.push({ categoryId, title, books })
      }
    }
    return { banners, featuredBooks, sections }
  }

  async fetchCategories(): Promise<LrtsCategory[]> {
    const data = await this.fetchNuxData('/category')
    const tabList = data?.data?.[0]?.tabList
    if (!Array.isArray(tabList)) return []
    return tabList
      .filter((t: any) => t?.id && t?.name)
      .map((t: any) => ({
        id: Number(t.id),
        name: String(t.name),
        type: t.type != null ? Number(t.type) : undefined,
      }))
  }

  async fetchRankList(rankId: number, rangeType = 1): Promise<LrtsBook[]> {
    const data = await this.fetchNuxData(`/rankList?id=${rankId}&rangeType=${rangeType}`)
    const bookList = data?.data?.[0]?.bookList
    if (!Array.isArray(bookList)) return []
    return bookList.map(rankBookToLrtsBook)
  }

  async fetchPlayUrl(_episode: AudioEpisode): Promise<string> {
    // TODO 调研：LRTS 单集 path 在 SSR 阶段为空，需二次 API（推测走 TME / 腾讯系 CDN）。
    // 调研路径：(1) 抓 LRTS native APP 网络包；(2) curl m.lrts.me/book/<id> 后 Chrome DevTools
    // 监听用户点击播放时的 XHR。
    // 完成前 user 点单集会收到「LRTS 播放 URL 调研中」toast（见 EpisodeRow.vue）。
    throw new Error('LRTS 播放 URL 调研中（详见 docs/LRTS-INTEGRATION-SPEC.md §1.3）')
  }
}

/** 测试用：重置单例缓存。 */
export function resetLrtsAdapter(): void {
  // factory.ts 的 resetAudioFactory 已处理单例；这里留个 noop 兼容旧 import
}