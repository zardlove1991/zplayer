/**
 * CopyManga (拷贝漫画) adapter — 主源（同族源共用此实现）。
 *
 * 实测（2026-08-09）：
 *   - 搜索  GET /api/v3/search/comic?q=&limit=&offset=&platform=3 → results.list[]
 *   - 详情  GET /api/v3/comic2/{path_word}?platform=3 → results.comic + results.groups
 *   - 章节  GET /api/v3/comic/{path_word}/group/{group}/chapters?limit=&offset=&platform=3 → results.list[]
 *   - 正文  GET /api/v3/comic/{path_word}/chapter/{uuid}?platform=3 → results.chapter.contents[].url（v1 可用，chapter2 变体当前返回 HTML）
 *   - 首页  GET /api/v3/h5/homeIndex?platform=3 → results.rankWeeklyFreeComics / updateWeeklyFreeComics
 *   - 排行  GET /api/v3/ranks?platform=3 → results.list[]
 * 图片无防盗链（mangafunb.fun 不带 Referer 直接 200），<img> 直连即可。
 *
 * 同族镜像源：热辣漫画（relamanhua）3 个域名与拷贝漫画是同一套后端（搜索/详情/章节/正文/首页/排行
 * 响应结构一致，实测逐字节相同），因此本类支持构造参数化 baseURL/key/name/webUrl/referer，
 * 由 factory 注册多个实例作为容灾镜像。默认无参构造仍是拷贝漫画。
 */
// 精确模块而非 @zplayer/shared/core barrel：后者带副作用，会污染 cli-kit 的 esbuild 模块图。
import type { HttpClient } from '../../../core/types'
import { useHttpClient } from '../../../core/http'
import type {
  ComicBook, ComicCapabilities, ComicCategory, ComicCategoryQuery, ComicChapter,
  ComicChapterContent, ComicGroup, ComicHomeResult, ComicListItem, IComicAdapter,
} from '../types'

const BASE = 'https://api.2024manga.com'
const SITE_KEY = 'copymanga'
const SITE_NAME = '拷贝漫画'
const SITE_WEB = 'https://www.mangacopy.com'
const PAGE_SIZE = 21

/**
 * 官方 themes 端点阶段性返回“服务器升级中”页面。这里使用站点筛选页暴露的
 * 稳定通用 theme ID，避免分类浏览依赖一个当前不可用的接口。
 */
const COPY_MANGA_CATEGORIES: ComicCategory[] = [
  { id: 'all', name: '全部' },
  { id: 'aiqing', name: '爱情' },
  { id: 'qihuan', name: '奇幻' },
  { id: 'rexue', name: '热血' },
  { id: 'maoxian', name: '冒险' },
  { id: 'gaoxiao', name: '搞笑' },
  { id: 'xiaoyuan', name: '校园' },
  { id: 'dushi', name: '都市' },
  { id: 'xuanyi', name: '悬疑' },
  { id: 'zhentan', name: '侦探' },
  { id: 'kongbu', name: '恐怖' },
  { id: 'zhanzheng', name: '战争' },
  { id: 'lishi', name: '历史' },
  { id: 'jingji', name: '竞技' },
  { id: 'hougong', name: '后宫' },
  { id: 'baihe', name: '百合' },
  { id: 'kehuan', name: '科幻' },
  { id: 'gedou', name: '格斗' },
  { id: 'wuxia', name: '武侠' },
  { id: 'xianxia', name: '仙侠' },
  { id: 'meishi', name: '美食' },
  { id: 'zhichang', name: '职场' },
  { id: 'zhiyu', name: '治愈' },
]

/** 同族源实例化参数（rela 等镜像源只改这几个字段）。 */
export interface CopyMangaSiteOptions {
  /** API base（不含 /api 路径） */
  baseURL: string
  /** 适配器唯一 key（历史/书架/健康检测均以此为准） */
  key: string
  /** UI 展示名 */
  name: string
  /** 网页端根地址（详情 sourceUrl 用） */
  webUrl: string
  /** 请求 Referer */
  referer: string
}

const DEFAULT_OPTIONS: CopyMangaSiteOptions = {
  baseURL: BASE,
  key: SITE_KEY,
  name: SITE_NAME,
  webUrl: SITE_WEB,
  referer: `${SITE_WEB}/`,
}

/**
 * 与官方 Android 客户端对齐的请求头。
 * UA/Referer 显式带上：mobile 端 UniHttpClient / H5 vite proxy 不会补头（desktop 主进程虽会补，但共享包不应依赖端上行为）。
 * Referer 按实例覆盖（镜像源指向各自网页端）。
 */
const PLATFORM_HEADERS: Record<string, string> = {
  platform: '3',
  version: '2024.4.28',
  webp: '1',
  accept: 'application/json',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
  Referer: `${SITE_WEB}/`,
}

// ─── raw API shapes ─────────────────────────────────────────────

interface RawComic {
  name: string
  path_word: string
  cover?: string
  author?: Array<{ name?: string }>
  popular?: number
  brief?: string
  theme?: Array<{ name?: string }>
  status?: { value?: number, display?: string }
  region?: { value?: number, display?: string }
  restrict?: { value?: number, display?: string }
  last_chapter?: { name?: string } | string
}

interface RawGroup {
  path_word: string
  name: string
  count: number
}

interface RawChapter {
  uuid: string
  name: string
  group_path_word?: string
  size?: number
  prev?: string | null
  next?: string | null
}

interface RawContent {
  url: string
}

interface RawListResult<T> {
  code: number
  results: {
    list: T[]
    total?: number
    limit?: number
    offset?: number
  }
}

function pickComicList(item: RawComic, site: string, lastChapter?: string): ComicListItem {
  return {
    site,
    bookId: item.path_word,
    title: item.name,
    coverUrl: item.cover || undefined,
    authors: item.author?.map(a => a.name).filter(Boolean) as string[] | undefined,
    lastChapter: lastChapter ?? (typeof item.last_chapter === 'object' && item.last_chapter ? item.last_chapter.name : undefined),
    popular: item.popular,
  }
}

export class CopyMangaAdapter implements IComicAdapter {
  readonly key: string
  readonly name: string
  readonly capabilities: ComicCapabilities = {
    search: true,
    detail: true,
    read: true,
    home: true,
    rank: true,
    category: true,
  }

  private http: HttpClient
  private readonly opts: CopyMangaSiteOptions

  constructor(http?: HttpClient)
  constructor(options?: Partial<CopyMangaSiteOptions>, http?: HttpClient)
  constructor(optionsOrHttp?: Partial<CopyMangaSiteOptions> | HttpClient, http?: HttpClient) {
    // 兼容旧签名 new CopyMangaAdapter(http)（单测注入 mock HttpClient）
    if (optionsOrHttp && typeof (optionsOrHttp as HttpClient).get === 'function') {
      this.http = optionsOrHttp as HttpClient
      this.opts = { ...DEFAULT_OPTIONS }
    }
    else {
      this.opts = { ...DEFAULT_OPTIONS, ...(optionsOrHttp as Partial<CopyMangaSiteOptions> | undefined) }
      this.http = http ?? useHttpClient()
    }
    this.key = this.opts.key
    this.name = this.opts.name
  }

  private get headers(): Record<string, string> {
    return { ...PLATFORM_HEADERS, Referer: this.opts.referer }
  }

  private get<T>(url: string, params?: Record<string, any>): Promise<T> {
    return this.http.get<T>(url, { params, headers: this.headers })
  }

  async search(keyword: string, page = 1): Promise<ComicListItem[]> {
    const data = await this.get<RawListResult<RawComic>>(`${this.opts.baseURL}/api/v3/search/comic`, {
      q: keyword,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
      platform: '3',
    })
    return (data.results?.list || []).map(item => pickComicList(item, this.key))
  }

  async getBookDetail(bookId: string): Promise<ComicBook> {
    const data = await this.get<{
      code: number
      results: {
        comic: RawComic
        groups: Record<string, RawGroup>
      }
    }>(`${this.opts.baseURL}/api/v3/comic2/${bookId}`, { platform: '3' })
    const { comic, groups } = data.results
    const groupsList: ComicGroup[] = Object.entries(groups || {}).map(([id, g]) => ({
      id,
      name: g.name || id,
      chapterCount: g.count || 0,
    }))
    return {
      ...pickComicList(comic, this.key),
      description: comic.brief || undefined,
      tags: comic.theme?.map(t => t.name).filter(Boolean) as string[] | undefined,
      status: comic.status?.display,
      region: comic.region?.display,
      groups: groupsList,
      restrict: comic.restrict?.value,
      sourceUrl: `${this.opts.webUrl}/comic/${comic.path_word}`,
    }
  }

  async getChapters(bookId: string, groupId: string, page = 1): Promise<ComicChapter[]> {
    const data = await this.get<RawListResult<RawChapter>>(
      `${this.opts.baseURL}/api/v3/comic/${bookId}/group/${groupId}/chapters`,
      { limit: 100, offset: (page - 1) * 100, platform: '3' },
    )
    return (data.results?.list || []).map(c => ({
      id: c.uuid,
      title: c.name,
      groupId: c.group_path_word || groupId,
      pageCount: c.size,
      prevId: c.prev || undefined,
      nextId: c.next || undefined,
    }))
  }

  async getChapterContent(bookId: string, chapterId: string): Promise<ComicChapterContent> {
    const data = await this.get<{
      code: number
      results: {
        chapter: RawChapter & { contents?: RawContent[] }
      }
    }>(`${this.opts.baseURL}/api/v3/comic/${bookId}/chapter/${chapterId}`, { platform: '3' })
    const ch = data.results.chapter
    return {
      chapter: {
        id: ch.uuid,
        title: ch.name,
        groupId: ch.group_path_word,
        pageCount: ch.size,
        prevId: ch.prev || undefined,
        nextId: ch.next || undefined,
      },
      pages: (ch.contents || []).map((p, i) => ({ url: p.url, index: i })),
    }
  }

  async getHome(): Promise<ComicHomeResult> {
    const data = await this.get<{
      code: number
      results: {
        rankWeeklyFreeComics?: { list?: Array<{ comic: RawComic }> }
        updateWeeklyFreeComics?: { list?: Array<{ comic: RawComic, name?: string }> }
      }
    }>(`${this.opts.baseURL}/api/v3/h5/homeIndex`, { platform: '3' })
    const results = data.results || {}
    const weeklyFree = (results.rankWeeklyFreeComics?.list || [])
      .map(item => pickComicList(item.comic, this.key))
    const weeklyUpdates = (results.updateWeeklyFreeComics?.list || [])
      .map(item => pickComicList(item.comic, this.key, item.name))
    return { weeklyFree, weeklyUpdates }
  }

  async getRanking(page = 1): Promise<ComicListItem[]> {
    const data = await this.get<RawListResult<{ comic: RawComic }>>(`${this.opts.baseURL}/api/v3/ranks`, {
      platform: '3',
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    })
    return (data.results?.list || []).map(item => pickComicList(item.comic, this.key))
  }

  async getCategories(): Promise<ComicCategory[]> {
    return COPY_MANGA_CATEGORIES.map(category => ({ ...category }))
  }

  async getCategoryComics(query: ComicCategoryQuery, page = 1): Promise<ComicListItem[]> {
    const theme = query.category === 'all' ? undefined : query.category
    const data = await this.get<RawListResult<RawComic>>(`${this.opts.baseURL}/api/v3/comics`, {
      ...(theme ? { theme } : {}),
      ordering: query.ordering === 'updated' ? '-datetime_updated' : '-popular',
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
      platform: '3',
    })
    return (data.results?.list || []).map(item => pickComicList(item, this.key))
  }
}
