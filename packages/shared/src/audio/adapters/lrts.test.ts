/**
 * LRTS adapter 单测 —— 用最小 NUXT payload fixture 覆盖关键解析路径。
 *
 * 注意：LRTS HTML 模板很长，单测用最小 IIFE 字符串即可覆盖 adapter 解析逻辑。
 * 真实 HTML → NUXT payload 完整性靠 SSR 站点抓包验证（见 docs/LRTS-INTEGRATION-SPEC.md §1）。
 */
import { describe, it, expect } from 'vitest'
import { LrtsAdapter } from './lrts'

// 模板：把 IIFE payload 包装成 HTML 字符串喂给 fetchText
function wrapHtml(nuxtIife: string): string {
  return `<html><body><script>window.__NUXT__=${nuxtIife}</script></body></html>`
}

// 用真实 SSR payload 简化的 fixture（替换变量名 a/b/c 为具体值便于阅读）
const BOOK_NUXT = `(function(){
return {
  layout: "default",
  data: [{
    bookId: 73463570,
    tabIndex: 0,
    bookDetail: {
      id: 73463570,
      name: "史上最强炼气期",
      author: "李道然",
      announcer: "尖儿的有声小说",
      cover: "https://bookpic.lrts.me/test-cover.png",
      bestCover: "https://bookpic.lrts.me/test-best.png",
      desc: "修炼了将近五千年的方羽",
      length: 3404238,
      sections: 2,
      feeType: 0,
      cantListen: 0,
      cantDown: 0,
      appOnly: 0,
      typeId: 11,
      typeName: "玄幻奇幻",
      fatherTypeId: 1,
      fatherTypeName: "有声小说",
      download: 100,
      plays: 5000,
      score: 9.0,
      commentCount: 10,
      lastUpdateTime: "2026-01-01 12:00:00",
      tags: ["玄幻"],
      state: 1
    },
    menuList: [
      {
        id: 7346357000010001,
        sectionId: "7346357000010001",
        section: 1,
        name: "史上最强炼气期 片花",
        length: 166,
        size: "1014981",
        cantListen: 0,
        lastModify: "1780300581000"
      },
      {
        id: 7346357000010002,
        sectionId: "7346357000010002",
        section: 2,
        name: "第1集 入门",
        length: 1800,
        size: "5024000",
        cantListen: 0,
        lastModify: "1780400581000"
      }
    ]
  }],
  fetch: {}, error: null, state: {}, serverRendered: true, routePath: "/book/73463570"
}
})()`

const CATEGORY_NUXT = `(function(){
return {
  layout: "default",
  data: [{
    tabList: [
      { id: 5176, name: "文学佳作", type: 1 },
      { id: 5177, name: "人文历史", type: 1 },
      { id: 5178, name: "儿童", type: 1 }
    ]
  }],
  fetch: {}, error: null, state: {}, serverRendered: true
}
})()`

const RANK_NUXT = `(function(){
return {
  layout: "default",
  data: [{
    rankId: 75,
    list: [],
    bookList: [
      {
        id: 29513169,
        name: "盗墓笔记",
        author: "南派三叔",
        cover: "https://bookpic.lrts.me/dao.png",
        duration: 50000,
        sections: 793,
        feeType: 0,
        plays: 29680446,
        score: 9.7,
        typeName: "悬疑",
        fatherTypeName: "有声小说",
        state: 2
      }
    ]
  }]
}
})()`

const HOME_NUXT = `(function(){
return {
  layout: "default",
  data: [{
    bannerList: [
      { bookId: 1, title: "本周热门", image: "https://bookpic.lrts.me/banner1.png", link: "/book/1" },
      { bookId: 2, title: "新书上架", image: "https://bookpic.lrts.me/banner2.png" }
    ],
    limitedFreeList: [
      { id: 100, name: "限免书1", author: "作者A", sections: 50 }
    ],
    recommendList: [
      { id: 200, name: "推荐书1", author: "作者B", sections: 100 }
    ],
    subTypeRecommendList: [
      {
        subTypeId: 11,
        title: "玄幻奇幻",
        recommendList: [
          { id: 300, name: "玄幻书1", author: "作者C" },
          { id: 301, name: "玄幻书2", author: "作者D" }
        ]
      },
      {
        subTypeId: 12,
        title: "都市传说",
        recommendList: [
          { id: 400, name: "都市书1", author: "作者E" }
        ]
      }
    ]
  }]
}
})()`

class FakeHttp {
  body: string
  status = 200
  headers: Record<string, string> = {}
  constructor(body: string) { this.body = body }
  async request<T>(opts: any) {
    return { data: this.body, statusCode: this.status } as { data: T, statusCode: number }
  }
}

function makeAdapter(body: string) {
  return new LrtsAdapter(new FakeHttp(body) as any)
}

describe('LrtsAdapter.fetchShow', () => {
  it('解析 bookDetail → AudioShow（id = lrts:<bookId>，medium=audiobook）', async () => {
    const show = await makeAdapter(wrapHtml(BOOK_NUXT)).fetchShow('lrts:73463570')
    expect(show.id).toBe('lrts:73463570')
    expect(show.sourceKind).toBe('lrts')
    expect(show.title).toBe('史上最强炼气期')
    expect(show.author).toContain('李道然')
    expect(show.author).toContain('尖儿的有声小说')
    expect(show.cover).toBe('https://bookpic.lrts.me/test-best.png')
    expect(show.feedUrl).toBe('') // LRTS 无 feedUrl
    expect(show.medium).toBe('audiobook') // fatherTypeName === '有声小说' → audiobook
    expect(show.category).toBe('玄幻奇幻')
    expect(show.lastFetchedAt).toBeGreaterThan(0)
  })

  it('非 lrts id 抛错', async () => {
    await expect(makeAdapter(wrapHtml(BOOK_NUXT)).fetchShow('rss:https://x')).rejects.toThrowError(/非 lrts id/)
  })

  it('bookId 无效抛错', async () => {
    await expect(makeAdapter(wrapHtml(BOOK_NUXT)).fetchShow('lrts:abc')).rejects.toThrowError(/bookId 无效/)
  })

  it('缺 bookDetail 抛错', async () => {
    const empty = wrapHtml(`(function(){ return { data: [{}] } })()`)
    await expect(makeAdapter(empty).fetchShow('lrts:1')).rejects.toThrowError(/缺少 bookDetail/)
  })
})

describe('LrtsAdapter.fetchEpisodes', () => {
  it('解析 menuList → AudioEpisode[]（audioUrl 留空、durationSec 解析）', async () => {
    const eps = await makeAdapter(wrapHtml(BOOK_NUXT)).fetchEpisodes('lrts:73463570')
    expect(eps).toHaveLength(2)
    expect(eps[0].id).toBe('7346357000010001')
    expect(eps[0].title).toBe('史上最强炼气期 片花')
    expect(eps[0].showId).toBe('lrts:73463570')
    expect(eps[0].audioUrl).toBe('') // fetchPlayUrl 二次拿
    expect(eps[0].mimeType).toBe('audio/mpeg')
    expect(eps[0].durationSec).toBe(166)
    expect(eps[0].size).toBe(1014981)
    expect(eps[0].pubDate).toBe(1780300581000)

    expect(eps[1].title).toBe('第1集 入门')
    expect(eps[1].durationSec).toBe(1800)
  })

  it('缺 menuList → 返回空数组', async () => {
    const empty = wrapHtml(`(function(){ return { data: [{ bookDetail: { id: 1, name: 'x' } }] } })()`)
    const eps = await makeAdapter(empty).fetchEpisodes('lrts:1')
    expect(eps).toEqual([])
  })
})

describe('LrtsAdapter.fetchCategories', () => {
  it('解析 tabList → LrtsCategory[]', async () => {
    const cats = await makeAdapter(wrapHtml(CATEGORY_NUXT)).fetchCategories()
    expect(cats).toHaveLength(3)
    expect(cats[0]).toEqual({ id: 5176, name: '文学佳作', type: 1 })
    expect(cats[1].name).toBe('人文历史')
  })

  it('空 tabList → 空数组', async () => {
    const empty = wrapHtml(`(function(){ return { data: [{ tabList: [] }] } })()`)
    expect(await makeAdapter(empty).fetchCategories()).toEqual([])
  })
})

describe('LrtsAdapter.fetchRankList', () => {
  it('解析 bookList → LrtsBook[]', async () => {
    const books = await makeAdapter(wrapHtml(RANK_NUXT)).fetchRankList(75)
    expect(books).toHaveLength(1)
    expect(books[0].id).toBe(29513169)
    expect(books[0].name).toBe('盗墓笔记')
    expect(books[0].author).toBe('南派三叔')
    expect(books[0].plays).toBe(29680446)
    expect(books[0].score).toBe(9.7)
    expect(books[0].sections).toBe(793)
    expect(books[0].state).toBe(2)
  })

  it('空 bookList → 空数组', async () => {
    const empty = wrapHtml(`(function(){ return { data: [{ bookList: [] }] } })()`)
    expect(await makeAdapter(empty).fetchRankList(999)).toEqual([])
  })
})

describe('LrtsAdapter.fetchHomeFeed', () => {
  it('解析 banners + featuredBooks（多源去重）+ sections', async () => {
    const home = await makeAdapter(wrapHtml(HOME_NUXT)).fetchHomeFeed()
    expect(home.banners).toHaveLength(2)
    expect(home.banners[0].bookId).toBe(1)
    expect(home.banners[0].title).toBe('本周热门')
    expect(home.banners[0].image).toBe('https://bookpic.lrts.me/banner1.png')

    expect(home.featuredBooks).toHaveLength(2) // limitedFreeList + recommendList 各 1 条
    expect(home.featuredBooks.map(b => b.id).sort()).toEqual([100, 200])

    expect(home.sections).toHaveLength(2) // 玄幻奇幻 + 都市传说
    expect(home.sections[0].categoryId).toBe(11)
    expect(home.sections[0].title).toBe('玄幻奇幻')
    expect(home.sections[0].books).toHaveLength(2)
    expect(home.sections[1].title).toBe('都市传说')
    expect(home.sections[1].books).toHaveLength(1)
  })

  it('空数据 → 空 feed', async () => {
    const empty = wrapHtml(`(function(){ return { data: [{}] } })()`)
    const home = await makeAdapter(empty).fetchHomeFeed()
    expect(home.banners).toEqual([])
    expect(home.featuredBooks).toEqual([])
    expect(home.sections).toEqual([])
  })
})

describe('LrtsAdapter.fetchPlayUrl', () => {
  it('当前抛错（spec §1.3 调研未完成）', async () => {
    await expect(makeAdapter('').fetchPlayUrl({
      id: '1',
      showId: 'lrts:1',
      title: 'x',
      audioUrl: '',
      mimeType: 'audio/mpeg',
    })).rejects.toThrowError(/LRTS 播放 URL 调研中/)
  })
})

describe('LrtsAdapter 错误处理', () => {
  it('fetchText 非 2xx 抛错', async () => {
    const http = new FakeHttp('error')
    http.status = 500
    await expect(new LrtsAdapter(http as any).fetchShow('lrts:1')).rejects.toThrowError(/HTTP 500/)
  })

  it('fetchText HTML 不含 NUXT 抛错', async () => {
    await expect(makeAdapter('<html>no nuxt</html>').fetchShow('lrts:1')).rejects.toThrowError(/缺少 __NUXT__/)
  })
})