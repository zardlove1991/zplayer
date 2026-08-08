/**
 * CopyManga (拷贝漫画) adapter — 主源。
 *
 * 实测（2026-08-09）：
 *   - 搜索  GET /api/v3/search/comic?q=&limit=&offset=&platform=3 → results.list[]
 *   - 详情  GET /api/v3/comic2/{path_word}?platform=3 → results.comic + results.groups
 *   - 章节  GET /api/v3/comic/{path_word}/group/{group}/chapters?limit=&offset=&platform=3 → results.list[]
 *   - 正文  GET /api/v3/comic/{path_word}/chapter/{uuid}?platform=3 → results.chapter.contents[].url（v1 可用，chapter2 变体当前返回 HTML）
 *   - 首页  GET /api/v3/h5/homeIndex?platform=3 → results.rankWeeklyFreeComics / updateWeeklyFreeComics
 *   - 排行  GET /api/v3/ranks?platform=3 → results.list[]
 * 图片无防盗链（mangafunb.fun 不带 Referer 直接 200），<img> 直连即可。
 */
import type { HttpClient } from '@zplayer/shared/core'
import { useHttpClient } from '@zplayer/shared/core'
import type {
  ComicBook, ComicCapabilities, ComicChapter, ComicChapterContent, ComicGroup,
  ComicHomeResult, ComicListItem, IComicAdapter,
} from '../types'

const BASE = 'https://api.2024manga.com'
const SITE_KEY = 'copymanga'
const SITE_NAME = '拷贝漫画'
const PAGE_SIZE = 21

/** 与官方 Android 客户端对齐的请求头；UA/Referer 由 desktop 主进程 buildResourceHeaders 补。 */
const PLATFORM_HEADERS: Record<string, string> = {
  platform: '3',
  version: '2024.4.28',
  webp: '1',
  accept: 'application/json',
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
  readonly key = SITE_KEY
  readonly name = SITE_NAME
  readonly capabilities: ComicCapabilities = {
    search: true,
    detail: true,
    read: true,
    home: true,
    rank: true,
    category: false,
  }

  private http: HttpClient

  constructor(http?: HttpClient) {
    this.http = http ?? useHttpClient()
  }

  private get<T>(url: string, params?: Record<string, any>): Promise<T> {
    return this.http.get<T>(url, { params, headers: PLATFORM_HEADERS })
  }

  async search(keyword: string, page = 1): Promise<ComicListItem[]> {
    const data = await this.get<RawListResult<RawComic>>(`${BASE}/api/v3/search/comic`, {
      q: keyword,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
      platform: '3',
    })
    return (data.results?.list || []).map(item => pickComicList(item, SITE_KEY))
  }

  async getBookDetail(bookId: string): Promise<ComicBook> {
    const data = await this.get<{
      code: number
      results: {
        comic: RawComic
        groups: Record<string, RawGroup>
      }
    }>(`${BASE}/api/v3/comic2/${bookId}`, { platform: '3' })
    const { comic, groups } = data.results
    const groupsList: ComicGroup[] = Object.entries(groups || {}).map(([id, g]) => ({
      id,
      name: g.name || id,
      chapterCount: g.count || 0,
    }))
    return {
      ...pickComicList(comic, SITE_KEY),
      description: comic.brief || undefined,
      tags: comic.theme?.map(t => t.name).filter(Boolean) as string[] | undefined,
      status: comic.status?.display,
      region: comic.region?.display,
      groups: groupsList,
      restrict: comic.restrict?.value,
      sourceUrl: `https://www.mangacopy.com/comic/${comic.path_word}`,
    }
  }

  async getChapters(bookId: string, groupId: string, page = 1): Promise<ComicChapter[]> {
    const data = await this.get<RawListResult<RawChapter>>(
      `${BASE}/api/v3/comic/${bookId}/group/${groupId}/chapters`,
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
    }>(`${BASE}/api/v3/comic/${bookId}/chapter/${chapterId}`, { platform: '3' })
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
    }>(`${BASE}/api/v3/h5/homeIndex`, { platform: '3' })
    const results = data.results || {}
    const weeklyFree = (results.rankWeeklyFreeComics?.list || [])
      .map(item => pickComicList(item.comic, SITE_KEY))
    const weeklyUpdates = (results.updateWeeklyFreeComics?.list || [])
      .map(item => pickComicList(item.comic, SITE_KEY, item.name))
    return { weeklyFree, weeklyUpdates }
  }

  async getRanking(page = 1): Promise<ComicListItem[]> {
    const data = await this.get<RawListResult<{ comic: RawComic }>>(`${BASE}/api/v3/ranks`, {
      platform: '3',
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    })
    return (data.results?.list || []).map(item => pickComicList(item.comic, SITE_KEY))
  }
}