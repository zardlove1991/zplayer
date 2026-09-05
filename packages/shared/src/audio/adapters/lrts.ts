/**
 * LRTS adapter —— 懒人听书 (lrts.me / m.lrts.me) API。
 *
 * 设计原则：
 * - m.lrts.me 是 Nuxt SSR 站点，HTML 内嵌 `window.__NUXT__` 完整数据。
 *   adapter 拉 HTML → eval NUXT IIFE → 取 data[0] 字段（不需要 headless browser）。
 * - menuList[].path 是空字符串（SSR 不返回播放 URL），fetchPlayUrl 暂抛 Error 调研。
 * - 搜索是客户端 AJAX（SSR data[0] = {}），本期不做 searchShows 接口（adapter 留 TODO）。
 *
 * 真实 SSR payload 形状（2026-08-26 实测）：
 * - /boutique/list     → data[0] = { ids: string[], list: BookItem[] }
 *                        BookItem 字段：announcer/author/baseEntityType/cover/desc/entityId/entityType/
 *                                      id/name/payType/playCount/recReason/strategy/tags/typeName
 *                        **没有** bannerList / limitedFreeList / recommendList / subTypeRecommendList
 *                        （spec §1.1 写错了，按实样为准）。
 * - /                 → data[0] = { bannerList, tagAction, blockList }   ← 轮播在首页，不在 /boutique/list
 * - /category          → data[0] = { ablumnTypeList, hotCategory, bookTypeList, otherList }
 * - /rankList          → data[0] = { groupList, rankId, list, bookList, badgeList, selectList, ... }
 * - /book/<id>         → data[0] = { bookDetail, menuList, ... }
 *
 * 本期实现：
 * - fetchHomeFeed()         —— /boutique/list 拿 featuredBooks
 * - fetchCategories()       —— /category 拿 tabList
 * - fetchRankList(rankId)   —— /rankList 拿 bookList
 * - fetchShow(id)           —— /book/<bookId> 拿 bookDetail → AudioShow
 * - fetchEpisodes(id)       —— /book/<bookId> 拿 menuList → AudioEpisode[]
 * - fetchPlayUrl()          —— Error 占位（spec §1.3 调研未完成）
 *
 * 后续工作：接 LRTS 私有 API 拿单集播放 URL；接搜索 AJAX endpoint；
 *          接 / 拿 bannerList 加到 home feed（本期不做）。
 */

import { AudioAdapterBase, toQueryString } from './base'
import type {
  AudioEpisode,
  AudioShow,
  IAudioAdapter,
  ILrtsAdapter,
  LrtsBook,
  LrtsCategory,
  LrtsHomeFeed,
} from '../types'
import { makeAudioId, parseAudioId } from '../types'

/** LRTS `/ajax/search` bookResult 项 → LrtsBook。
 *  搜索接口的字段命名与 bookDetail 略有不同（desc/description、plays/playCount、lastUpdateTime 等）。 */
function searchResultToLrtsBook(b: any): LrtsBook {
  return {
    id: Number(b.id),
    name: String(b.name || ''),
    author: String(b.author || ''),
    announcer: b.announcer ? String(b.announcer) : undefined,
    cover: String(b.cover || ''),
    bestCover: b.bestCover ? String(b.bestCover) : undefined,
    desc: b.desc ? String(b.desc) : undefined,
    length: Number(b.length) || undefined,
    sections: Number(b.sections) || undefined,
    feeType: Number(b.feeType),
    cantListen: b.cantListen === 1 ? 1 : 0,
    cantDown: b.cantDown === 1 ? 1 : 0,
    appOnly: b.appOnly === 1 ? 1 : 0,
    typeId: Number(b.typeId) || undefined,
    typeName: b.typeName ? String(b.typeName) : undefined,
    fatherTypeId: Number(b.fatherTypeId) || undefined,
    fatherTypeName: b.fatherTypeName ? String(b.fatherTypeName) : undefined,
    tags: Array.isArray(b.tags) ? b.tags.map(String) : undefined,
    state: Number(b.state) || undefined,
    plays: Number(b.plays) || undefined,
    download: Number(b.download) || undefined,
    score: Number(b.score) || undefined,
    commentCount: Number(b.commentCount) || undefined,
    lastUpdateTime: b.lastUpdateTime ? String(b.lastUpdateTime) : undefined,
    recReason: b.recReason ? String(b.recReason) : undefined,
  }
}
const LRTS_HOST = 'https://m.lrts.me'
const LRTS_USER_AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'

/**
 * LRTS AJAX 接口必须带的 headers：
 * - X-Requested-With: XMLHttpRequest（否则返回空数据）
 * - Referer: 同源（防 CSRF）
 */
function lrtsHeaders(): Record<string, string> {
  return {
    'User-Agent': LRTS_USER_AGENT,
    'X-Requested-With': 'XMLHttpRequest',
    'Referer': `${LRTS_HOST}/`,
  }
}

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
  // LRTS 实体类型：menuList 上下文不直接给 entityType，按 bookDetail 体系固定 3（有声书）。
  // 专辑（entityType=1）在 LRTS 当前节目库里不会出现，保留扩展点。
  const entityType = 3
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
    section: Number(item.section) || undefined,
    entityType,
    cantListen: item.cantListen === 1 ? 1 : 0,
    // VIP 锁定：payType=2 表示付费/VIP，buy=1 表示已购买（已购不锁定）。
    // 实测 section 1~4 的 payType=0（免费），section 5 起 payType=2（VIP）。
    isVip: item.payType === 2 && item.buy !== 1,
  }
}

/**
 * LRTS 排行 / 推荐书单 → LrtsBook（rankList.bookList 等数据源用）。
 *
 * 字段命名沿用 bookDetail / rankList 体系：`plays` / `duration` / `sections` / `feeType` / `state` 等。
 * 不带 `playCount`（那是 boutique 列表用的别名，见 `boutiqueBookToLrtsBook`）。
 */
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

/**
 * /boutique/list 列表项 → LrtsBook。
 *
 * 该页面数据只有少量字段：`announcer` / `author` / `cover` / `desc` / `id` / `name` /
 * `playCount`（注意是 playCount 不是 plays）/ `recReason` / `tags` / `typeName`。
 * 缺字段统一留 undefined，不去 rank 页那里「猜」——后续 AudioShow 详情拉时会补齐。
 */
function boutiqueBookToLrtsBook(b: any): LrtsBook {
  const id = Number(b?.id)
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error(`boutique 项缺少 id：${JSON.stringify(b).slice(0, 120)}`)
  }
  return {
    id,
    name: String(b?.name || ''),
    author: String(b?.author || ''),
    announcer: b?.announcer ? String(b.announcer) : undefined,
    cover: String(b?.cover || ''),
    bestCover: b?.bestCover ? String(b.bestCover) : undefined,
    desc: b?.desc ? String(b.desc) : undefined,
    shortRecReason: b?.shortRecReason ? String(b.shortRecReason) : undefined,
    typeName: b?.typeName ? String(b.typeName) : undefined,
    tags: Array.isArray(b?.tags) ? (b.tags as any[]).map(t => t?.name ? String(t.name) : '').filter(Boolean) : undefined,
    recReason: b?.recReason ? String(b.recReason) : undefined,
    plays: Number(b?.playCount) || undefined,
    score: Number(b?.score) || undefined,
    state: Number(b?.state) || undefined,
    hot: Number(b?.hot) || undefined,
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
    const html = await this.fetchText(url, lrtsHeaders(), { browserUa: true })
    const m = html.match(/__NUXT__\s*=\s*(.*?)<\/script>/s)
    // 诊断：非 2xx 已在 fetchText 抛 HTTP xxx；2xx 但缺 payload 多半是 WAF 挑战页/改版，带片段定位
    if (!m) throw new Error(`LRTS: ${path} 缺少 __NUXT__ payload（响应前 120 字：${html.slice(0, 120)}）`)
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

  /**
   * 拉单集列表。主路径走 `/ajax/getBookMenu` 分页接口。
   *
   * 接口返回（2026-08-27 抓包实测）：
   * { status: 0, data: null, bookId, sections(=总集数), userType, list: [...] }
   * - list 在顶层，不在 data 里
   * - 总集数字段是 `sections`（不是 total）
   * - list 项字段：id / sectionId / section / name / length / size / lastModify /
   *   state / plays / tmeId / feeType / payType / buy / strategy / cantListen / path 等
   *
   * 入参：pageNum 从 1 开始；pageSize 默认 50。
   * 出参：{ episodes, total, hasMore }
   *
   * ⚠️ UA 校验与 APP 端通道（2026-09-05 curl 实测）：LRTS 全站（SSR + /ajax/*）强校验
   * 浏览器 User-Agent——非浏览器 UA 时 AJAX 返回 status 483「请求验证失败」、SSR 直接
   * 404。H5 端浏览器自带浏览器 UA + /__proxy/ 透传所以不受影响；APP 端 uni.request
   * 自定义 User-Agent header 存在不生效的已知限制（DCloud 问答 #68308），因此本 adapter
   * 全部请求走 fetchText 的 browserUa 通道（APP 端 = plus.net.XMLHttpRequest 显式设 UA）。
   * SSR menuList fallback 只防「WAF/CDN 对 /ajax/ 路径单独拦截」的场景——UA 整体不生效
   * 时 SSR 同样 404，两路都失败会抛 AJAX 的错（带响应片段，定位价值更高）。
   */
  async fetchEpisodes(id: string, pageNum = 1, pageSize = 50): Promise<{
    episodes: AudioEpisode[]
    total: number
    hasMore: boolean
  }> {
    const bookId = bookIdFromId(id)
    const showId = makeAudioId('lrts', bookId)
    let ajaxError: unknown
    try {
      return await this.fetchEpisodesByAjax(bookId, showId, pageNum, pageSize)
    }
    catch (e) {
      // 诊断：SSR 降级触发 = AJAX 主路径失败（483 UA 校验 / WAF / 网络层）。
      // 降级成功功能不受影响，但每次都拉全量 HTML（慢），真机日志里必须可见。
      ajaxError = e
      console.warn('[lrts] getBookMenu AJAX 失败，降级 SSR menuList：', e instanceof Error ? e.message : e)
    }
    try {
      return await this.fetchEpisodesBySsr(bookId, showId, pageNum, pageSize)
    }
    catch (e) {
      console.warn('[lrts] SSR 降级也失败（bookId=%s）：', bookId, e instanceof Error ? e.message : e)
      // 双路径都失败时抛 AJAX 的错——它带响应片段，定位价值更高
      throw ajaxError
    }
  }

  private async fetchEpisodesByAjax(bookId: number, showId: string, pageNum: number, pageSize: number): Promise<{
    episodes: AudioEpisode[]
    total: number
    hasMore: boolean
  }> {
    const url = `${LRTS_HOST}/ajax/getBookMenu?${toQueryString({
      bookId,
      pageNum,
      pageSize,
      sortType: 0,
    })}`
    const json = await this.fetchText(url, lrtsHeaders(), { browserUa: true })
    let data: any
    try {
      data = JSON.parse(json)
    }
    catch {
      // 2xx 但非 JSON：多半是 WAF 挑战页 / CDN 错误页，带片段定位（「拉取单集失败」主路径）
      throw new Error(`LRTS getBookMenu 响应非 JSON（前 120 字：${json.slice(0, 120)}）`)
    }
    if (data?.status && data.status !== 0) {
      throw new Error(`LRTS getBookMenu 失败：${data.msg || `status=${data.status}`}`)
    }
    // list 在顶层，不在 data 里；总集数字段是 sections
    const list = data?.list || []
    const total = Number(data?.sections) || 0
    if (!Array.isArray(list)) return { episodes: [], total, hasMore: false }
    const episodes: AudioEpisode[] = []
    for (const item of list) {
      const ep = menuItemToEpisode(item, showId)
      if (ep) episodes.push(ep)
    }
    const hasMore = pageNum * pageSize < total
    return { episodes, total, hasMore }
  }

  /** SSR 降级路径：/book/<id> 的 __NUXT__ payload 带全量 menuList，按页切片模拟分页。 */
  private async fetchEpisodesBySsr(bookId: number, showId: string, pageNum: number, pageSize: number): Promise<{
    episodes: AudioEpisode[]
    total: number
    hasMore: boolean
  }> {
    const data = await this.fetchNuxData(`/book/${bookId}`)
    const menuList = data?.data?.[0]?.menuList
    if (!Array.isArray(menuList) || !menuList.length) {
      throw new Error(`LRTS SSR /book/${bookId} 缺少 menuList`)
    }
    const total = menuList.length
    const start = (pageNum - 1) * pageSize
    const slice = menuList.slice(start, start + pageSize)
    const episodes: AudioEpisode[] = []
    for (const item of slice) {
      const ep = menuItemToEpisode(item, showId)
      if (ep) episodes.push(ep)
    }
    return { episodes, total, hasMore: start + slice.length < total }
  }

  // ─── ILrtsAdapter（LRTS 专用） ──────────

  async fetchHomeFeed(): Promise<LrtsHomeFeed> {
    const data = await this.fetchNuxData('/boutique/list')
    const d = data?.data?.[0] || {}

    // /boutique/list 实测只有 ids + list 两个顶层字段（spec §1.1 描述有误）。
    // - `list` 是 BookItem 数组（运营精选的整本推荐，每项有 cover/name/author/playCount/recReason）
    // - `ids` 是并行 ID 列表（用作 grid 排序参考），list 已包含完整字段，不再用 ids 反查
    // 之前的实现读 `bannerList` / `limitedFreeList` / `recommendList` / `subTypeRecommendList`
    // 这些字段在本页根本不存在，所以 featuredBooks / sections 一直是空，UI 啥都不显示。
    const rawList = Array.isArray(d.list) ? d.list : []
    const featuredBooks: LrtsBook[] = []
    for (const item of rawList) {
      try {
        featuredBooks.push(boutiqueBookToLrtsBook(item))
      }
      catch {
        // 缺 id 的占位项直接跳过
      }
    }

    // /boutique/list 不带 bannerList（轮播在 / 首页）；带 sections 字段也缺，先返回空数组。
    // UI 上 banners 段会自然不渲染（AudioHome.vue 已 v-if="homeFeed.banners.length"）。
    return {
      banners: [],
      featuredBooks,
      sections: [],
    }
  }

  /**
   * 分类列表：调 `/ajax/getCategory` 拿分类树。
   *
   * 接口返回（2026-08-27 抓包实测）：
   * { status: 0, data: { hotCategory, labelTypeList, ablumnTypeList, bookTypeList } }
   * - hotCategory: 热门频道（儿童故事/懒人周刊等），单对象带 subList
   * - labelTypeList: 标签分类（男频/女频/历史/儿童/财经...），数组
   * - ablumnTypeList: 专辑分类（主播节目），带二级 subList（情感/脱口秀/广播剧...）
   * - bookTypeList: 书籍分类（儿童/人文/有声小说/财经/曲艺戏曲/文学/相声评书/健康/历史/生活/成功），
   *   每个带二级 subList（有声小说下有奇幻/都市/穿越/武侠/青春/历史幻想/科幻/网游/军事/官场...）
   *
   * 出参：LrtsCategory[]，一级分类 + 各自的 subList（二级分类）。
   * 顺序：bookTypeList（书籍主体）→ labelTypeList（标签）→ ablumnTypeList（专辑）→ hotCategory（热门频道）。
   */
  async fetchCategories(): Promise<LrtsCategory[]> {
    const url = `${LRTS_HOST}/ajax/getCategory`
    const json = await this.fetchText(url, lrtsHeaders(), { browserUa: true })
    let data: any
    try {
      data = JSON.parse(json)
    }
    catch {
      throw new Error(`LRTS getCategory 响应非 JSON（前 120 字：${json.slice(0, 120)}）`)
    }
    if (data?.status && data.status !== 0) {
      throw new Error(`LRTS getCategory 失败：${data.msg || `status=${data.status}`}`)
    }
    const d = data?.data || {}
    const out: LrtsCategory[] = []
    const seen = new Set<number>()

    const pushCategory = (t: any) => {
      if (!t?.id || !t?.name) return
      const id = Number(t.id)
      if (!Number.isFinite(id) || id <= 0 || seen.has(id)) return
      seen.add(id)
      const subList: LrtsCategory[] = []
      if (Array.isArray(t.subList)) {
        for (const sub of t.subList) {
          if (!sub?.id || !sub?.name) continue
          const sid = Number(sub.id)
          if (!Number.isFinite(sid) || sid <= 0 || seen.has(sid)) continue
          seen.add(sid)
          subList.push({
            id: sid,
            name: String(sub.name),
            type: sub.type != null ? Number(sub.type) : undefined,
          })
        }
      }
      out.push({
        id,
        name: String(t.name),
        type: t.type != null ? Number(t.type) : undefined,
        subList: subList.length ? subList : undefined,
      })
    }

    // 主体：bookTypeList（儿童 / 人文 / 有声小说 / 财经 / ...）
    if (Array.isArray(d.bookTypeList)) {
      for (const t of d.bookTypeList) pushCategory(t)
    }
    // 标签：labelTypeList（男频 / 女频 / 历史 / 儿童 / 财经...）
    if (Array.isArray(d.labelTypeList)) {
      for (const t of d.labelTypeList) pushCategory(t)
    }
    // 专辑：ablumnTypeList（主播节目 → 情感/脱口秀/广播剧...）
    if (Array.isArray(d.ablumnTypeList)) {
      for (const t of d.ablumnTypeList) pushCategory(t)
    }
    // 热门频道：hotCategory 单对象
    if (d.hotCategory) pushCategory(d.hotCategory)

    return out
  }

  /**
   * 分类下的书籍列表：调 `/ajax/getResourceList` 拉某个分类下的书籍（分页）。
   *
   * 接口参数（2026-08-27 抓包实测）：
   * - entityId: 分类 id（如 80=人文, 1=有声小说）
   * - entityType: 实体类型（分类 = 1）
   * - pageNum / pageSize / dsize: 分页
   * - showFilters: 是否返回筛选条件（1 = 返回）
   *
   * 接口返回（实测）：
   * { status: 0, data: { bookCount, bookIds[], books[], filters[] }, msg: "" }
   * - 书籍列表在 data.books（不是 data.list！）
   * - 总数是 data.bookCount
   * - books[i] 字段：id / name / author / announcer / cover / desc / recReason /
   *   shortRecReason / score / state / hot / tags / entityType / rankingInfo 等
   *   **没有 playCount**
   */
  async fetchCategoryBooks(categoryId: number, pageNum = 1, pageSize = 20): Promise<{
    books: LrtsBook[]
    total: number
    hasMore: boolean
  }> {
    const url = `${LRTS_HOST}/ajax/getResourceList?${toQueryString({
      entityId: categoryId,
      entityType: 1, // 分类
      pageNum,
      pageSize,
      dsize: pageSize,
      showFilters: 1,
    })}`
    // 必须加 X-Requested-With，否则接口返回空数据
    const json = await this.fetchText(url, {
      'User-Agent': LRTS_USER_AGENT,
      'X-Requested-With': 'XMLHttpRequest',
      'Referer': `${LRTS_HOST}/category`,
    }, { browserUa: true })
    let data: any
    try {
      data = JSON.parse(json)
    }
    catch {
      throw new Error(`LRTS getResourceList 响应非 JSON（前 120 字：${json.slice(0, 120)}）`)
    }
    if (data?.status && data.status !== 0) {
      throw new Error(`LRTS getResourceList 失败：${data.msg || `status=${data.status}`}`)
    }
    // 真实结构：books 在顶层（不在 data 里），总数是顶层 bookCount
    const list = data?.books || []
    const total = Number(data?.bookCount) || list.length || 0
    if (!Array.isArray(list)) return { books: [], total, hasMore: false }
    const books: LrtsBook[] = []
    for (const item of list) {
      try {
        books.push(boutiqueBookToLrtsBook(item))
      }
      catch {
        // 缺 id 项跳过
      }
    }
    const hasMore = pageNum * pageSize < total
    return { books, total, hasMore }
  }

  async fetchRankList(rankId: number, rangeType = 1): Promise<LrtsBook[]> {
    const data = await this.fetchNuxData(`/rankList?id=${rankId}&rangeType=${rangeType}`)
    const bookList = data?.data?.[0]?.bookList
    if (!Array.isArray(bookList)) return []
    return bookList.map(rankBookToLrtsBook)
  }

  async searchBooks(keyword: string, pageSize = 20): Promise<LrtsBook[]> {
    const kw = keyword.trim()
    if (!kw) return []
    const url = `${LRTS_HOST}/ajax/search?keyWord=${encodeURIComponent(kw)}&pageSize=${pageSize}`
    const json = await this.fetchText(url, lrtsHeaders(), { browserUa: true })
    let data: any
    try {
      data = JSON.parse(json)
    }
    catch {
      throw new Error(`LRTS 搜索响应非 JSON（前 120 字：${json.slice(0, 120)}）`)
    }
    // 搜索接口返回 bookResult / albumResult / announcerResult / folderResult
    // 节目搜索只取 bookResult（有声书）
    const bookList = data?.data?.bookResult?.list
    if (!Array.isArray(bookList)) return []
    return bookList.map(searchResultToLrtsBook)
  }

  /**
   * LRTS 单集播放 URL：调 `/ajax/getListenPath` 拿签名 CDN 直链。
   *
   * 接口规律（2026-08-27 抓包实测）：
   * - 入参：entityId=bookId, entityType=3（有声书）| 1（专辑）, opType=1,
   *         sections=[<section>], type=0, id=<完整 sectionId>, section=<section>
   * - 出参：{ data: { path: "https://vb.stream.tencentmusic.com/...m4a?uid=...&vkey=..." } }
   *   - path 是带签名的时效性直链（含 vkey / ttl / fromTag / tid 鉴权参数），不能长期缓存
   *   - 失败时 data 里带 code / msg，UI 层 toast 提示
   *
   * 注意：签名 URL 有时效（ttl 通常 10 天），每次进播放页应重新调本接口拿新鲜 URL，
   *       不要持久化到 store（与 RSS 直链 audioUrl 可缓存不同）。
   */
  async fetchPlayUrl(episode: AudioEpisode): Promise<string> {
    const bookId = bookIdFromId(episode.showId)
    const section = episode.section
    if (!section || section < 1) {
      throw new Error(`LRTS episode 缺少 section 编号（id=${episode.id}），无法拼 getListenPath 参数`)
    }
    const entityType = episode.entityType ?? 3
    const url = `${LRTS_HOST}/ajax/getListenPath?${toQueryString({
      entityId: bookId,
      entityType,
      opType: 1,
      sections: JSON.stringify([section]),
      type: 0,
      id: episode.id,
      section,
    })}`
    const json = await this.fetchText(url, lrtsHeaders(), { browserUa: true })
    let data: any
    try {
      data = JSON.parse(json)
    }
    catch {
      throw new Error(`LRTS getListenPath 响应非 JSON（前 120 字：${json.slice(0, 120)}）`)
    }
    // 接口失败：data.code !== 0 时 data.msg 是错误原因
    if (data?.code && data.code !== 0) {
      throw new Error(`LRTS getListenPath 失败：${data.msg || `code=${data.code}`}`)
    }
    const path = data?.data?.path || data?.data?.url || data?.data?.audioUrl
    if (!path || typeof path !== 'string') {
      throw new Error(`LRTS getListenPath 返回缺少播放路径（data=${JSON.stringify(data?.data).slice(0, 200)}）`)
    }
    return path
  }
}

/** 测试用：重置单例缓存。 */
export function resetLrtsAdapter(): void {
  // factory.ts 的 resetAudioFactory 已处理单例；这里留个 noop 兼容旧 import
}
