/**
 * 规则漫画源（RuleBasedComicAdapter + zymk 内置规则）单元测试。
 *
 * 全部走 mock HttpClient（setPlatformHttp 注入），不联网：
 *   - utils：extractScriptJson / looseJsonParse / getByPath（裸 JS 对象解析）
 *   - zymk 详情：详情页即目录页 → 121 章 + meta 元数据 + default 分组
 *   - zymk 排行：/top/comic_click.html 第一榜 20 条 + popular
 *   - zymk 正文：window.comicInfo scriptJson → 图片 URL + prev/next 拼 kanman 数字 ID URL
 *   - capabilities 门控 + factory 注册
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { setPlatformHttp } from '@zplayer/shared/core'
import type { HttpClient, HttpRequestOptions } from '@zplayer/shared/core'
import { RuleBasedComicAdapter, ruleKeyFromOrigin } from '../adapters/sites/rule-based'
import { getComicAdapter } from '../adapters/factory'
import { extractScriptJson, looseJsonParse, getByPath } from '../adapters/utils'
import zymk from '../adapters/rules/zymk'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const FIXTURES: Record<string, string> = {
  'https://www.zymk.cn/1966/': readFileSync(path.join(__dirname, 'fixtures/zymk-detail-1966.html'), 'utf-8'),
  'https://www.zymk.cn/': readFileSync(path.join(__dirname, 'fixtures/zymk-home.html'), 'utf-8'),
  'https://www.zymk.cn/top/comic_click.html': readFileSync(path.join(__dirname, 'fixtures/zymk-rank.html'), 'utf-8'),
  'https://www.zymk.cn/1966/444164.html': readFileSync(path.join(__dirname, 'fixtures/kanman-chapter-slug.html'), 'utf-8'),
}

function mockHttp() {
  const calls: string[] = []
  const request = ((opts: HttpRequestOptions) => {
    calls.push(opts.url)
    const data = FIXTURES[opts.url] ?? ''
    return Promise.resolve({ data, statusCode: data ? 200 : 404 })
  }) as HttpClient['request']
  const http: HttpClient = {
    get: vi.fn(),
    post: vi.fn(),
    request,
  }
  return { http, calls }
}

beforeEach(() => {
  setPlatformHttp({
    client: mockHttp().http,
    proxyUrl: (u: string) => u,
    proxyResourceUrl: (u: string) => u,
  })
})

describe('script JSON utils', () => {
  it('extractScriptJson 提取 window.comicInfo 裸对象（多赋值 script）', () => {
    const html = [
      'window.$definitions={x:1},',
      'window.comicInfo={comic_id:105855,comic_newid:"yuanzun",boo_virtual_coin:!0,',
      'current_chapter:{chapter_name:"中奖公告",chapter_img_list:["https://img.kanman.com/a.jpg"]},',
      'prev_chapter:{chapter_newid:"wanjiefuli-1732150710"},next_chapter:null,},',
      'window.hideguide="false"',
    ].join('')
    const raw = extractScriptJson(html, 'comicInfo')
    expect(raw).toContain('comic_newid')
    expect(raw.startsWith('{')).toBe(true)
    expect(raw.endsWith('}')).toBe(true)
  })

  it('looseJsonParse + getByPath 解析裸对象字段', () => {
    const raw = '{comic_id:105855,comic_newid:"yuanzun",boo_virtual_coin:!0,current_chapter:{chapter_name:"中奖公告",chapter_img_list:["https://img.kanman.com/a.jpg"]},prev_chapter:{chapter_newid:"wanjiefuli-1732150710"},next_chapter:null,}'
    const obj = looseJsonParse<any>(raw)
    expect(obj.comic_newid).toBe('yuanzun')
    expect(obj.boo_virtual_coin).toBe(true)
    expect(obj.next_chapter).toBeNull()
    expect(getByPath(obj, 'current_chapter.chapter_name')).toBe('中奖公告')
    expect(getByPath(obj, 'current_chapter.chapter_img_list')).toHaveLength(1)
    expect(getByPath(obj, 'prev_chapter.chapter_newid')).toBe('wanjiefuli-1732150710')
  })
})

describe('zymk 规则源', () => {
  it('ruleKeyFromOrigin: https://www.zymk.cn → www_zymk_cn', () => {
    expect(ruleKeyFromOrigin('https://www.zymk.cn')).toBe('www_zymk_cn')
  })

  it('capabilities: 详情/阅读/首页/排行，无搜索/分类', () => {
    const adapter = new RuleBasedComicAdapter(zymk)
    expect(adapter.key).toBe('www_zymk_cn')
    expect(adapter.name).toBe('知音漫客')
    expect(adapter.capabilities).toEqual({
      search: false,
      detail: true,
      read: true,
      home: true,
      rank: true,
      category: false,
    })
  })

  it('getBookDetail: 详情页即目录页 → 元数据 + default 分组', async () => {
    const adapter = new RuleBasedComicAdapter(zymk)
    const book = await adapter.getBookDetail('https://www.zymk.cn/1966/')

    expect(book.site).toBe('www_zymk_cn')
    expect(book.bookId).toBe('https://www.zymk.cn/1966/')
    expect(book.title).toBe('元尊')
    expect(book.authors).toEqual(['未天传媒'])
    expect(book.coverUrl).toBe('https://chapter-cover.yyhao.com/file/cover/000/001/966.jpg-300x400')
    expect(book.tags).toEqual(['热血', '武侠'])
    expect(book.status).toBe('连载')
    expect(book.lastChapter).toBe('中奖公告 中奖公告')
    expect(book.description).toBeTruthy()
    expect(book.sourceUrl).toBe('https://www.zymk.cn/1966/')
    expect(book.groups).toEqual([{ id: 'default', name: '主线', chapterCount: 121 }])
  })

  it('getChapters: default 分组 121 章，id 为完整解析后的 zymk URL', async () => {
    const adapter = new RuleBasedComicAdapter(zymk)
    const chapters = await adapter.getChapters('https://www.zymk.cn/1966/', 'default', 1)

    expect(chapters).toHaveLength(121)
    expect(chapters[0]).toMatchObject({
      id: 'https://www.zymk.cn/1966/444164.html',
      title: '中奖公告',
      groupId: 'default',
    })
    // 详情页即目录页，无分页 → 第二页空
    expect(await adapter.getChapters('https://www.zymk.cn/1966/', 'default', 2)).toHaveLength(0)
  })

  it('getRanking: 第一榜 20 条 + popular；第二页空', async () => {
    const adapter = new RuleBasedComicAdapter(zymk)
    const items = await adapter.getRanking(1)

    expect(items).toHaveLength(20)
    expect(items[0]).toMatchObject({
      site: 'www_zymk_cn',
      bookId: 'https://www.zymk.cn/101/',
      title: '凤逆天下',
      popular: 3487415500,
    })
    expect(await adapter.getRanking(2)).toEqual([])
  })

  it('getHome: 每周更新 30 条 + 每周免费 27 条（三榜合并）', async () => {
    const adapter = new RuleBasedComicAdapter(zymk)
    const home = await adapter.getHome()

    // 更新记录：ul.comic-update li.item
    expect(home.weeklyUpdates).toHaveLength(30)
    expect(home.weeklyUpdates[0]).toMatchObject({
      site: 'www_zymk_cn',
      bookId: 'https://www.zymk.cn/1766/',
      title: '绝世武神',
      lastChapter: '395话1 践踏天才（1）',
    })

    // 每周免费：3 个 ul.rank-list 合并 27 条（打赏/收藏/月票 三榜各 9）
    expect(home.weeklyFree).toHaveLength(27)
    expect(home.weeklyFree[0]).toMatchObject({
      site: 'www_zymk_cn',
      bookId: 'https://www.zymk.cn/145/',
      title: '风起苍岚',
      coverUrl: 'https://chapter-cover.yyhao.com/file/cover/000/000/145.jpg-300x400',
      lastChapter: '2季340话 见者有份2',
      popular: 1586635,
    })
  })

  it('getChapterContent: scriptJson 图片 + title + prev 拼 kanman 数字 ID URL', async () => {
    const adapter = new RuleBasedComicAdapter(zymk)
    const bookId = 'https://www.zymk.cn/1966/'
    const chapterId = 'https://www.zymk.cn/1966/444164.html'
    const content = await adapter.getChapterContent(bookId, chapterId)

    expect(content.chapter.id).toBe(chapterId)
    expect(content.chapter.title).toBe('中奖公告 中奖公告')
    expect(content.pages.length).toBeGreaterThanOrEqual(1)
    expect(content.pages[0].index).toBe(0)
    expect(content.pages[0].url).toMatch(/^https:\/\//)
    // prev 用 kanman 数字 ID URL 模板（%c=comic_id, %s=prev_chapter.chapter_newid）
    expect(content.chapter.prevId).toBe('https://www.kanman.com/105855/wanjiefuli-1732150710.html')
    // next_chapter 为 null → undefined
    expect(content.chapter.nextId).toBeUndefined()
  })

  it('getChapterContent: next 存在时用 comic_id 拼下一话 URL（回归：slug 路径已失效）', async () => {
    const chapterUrl = 'https://www.zymk.cn/1966/444164.html'
    const html = [
      '<html><head></head><body><script>',
      'window.comicInfo={comic_id:105855,comic_newid:"yuanzun",',
      'current_chapter:{chapter_name:"中奖公告 中奖公告",chapter_img_list:["https://img.kanman.com/a.jpg"]},',
      'prev_chapter:{chapter_newid:"wanjiefuli-1732150710"},',
      'next_chapter:{chapter_newid:"zhongjianggonggao-1733298690"}},',
      '</script></body></html>',
    ].join('')

    FIXTURES[chapterUrl] = html
    const adapter = new RuleBasedComicAdapter(zymk)
    const content = await adapter.getChapterContent('https://www.zymk.cn/1966/', chapterUrl)

    expect(content.chapter.nextId).toBe('https://www.kanman.com/105855/zhongjianggonggao-1733298690.html')
  })

  it('factory: zymk 注册为 www_zymk_cn', () => {
    const adapter = getComicAdapter('www_zymk_cn')
    expect(adapter?.name).toBe('知音漫客')
    expect(adapter?.capabilities.rank).toBe(true)
  })
})
