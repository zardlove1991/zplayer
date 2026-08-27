/**
 * LRTS adapter 单测 —— 用最小 NUXT payload fixture 覆盖关键解析路径。
 *
 * 注意：LRTS HTML 模板很长，单测用最小 IIFE 字符串即可覆盖 adapter 解析逻辑。
 * 真实 HTML → NUXT payload 完整性靠 SSR 站点抓包验证（见 docs/LRTS-INTEGRATION-SPEC.md §1）。
 *
 * fixture 严格按 2026-08-26 实测 payload 形状构造（不是 spec §1.1 的旧描述）：
 * - /boutique/list     → data[0] = { ids: string[], list: BookItem[] }
 * - /category          → data[0] = { ablumnTypeList, hotCategory, bookTypeList, otherList }
 * - /rankList          → data[0] = { ..., bookList: [...] }
 * - /book/<id>         → data[0] = { bookDetail, menuList, ... }
 */
import { describe, it, expect, vitest } from 'vitest'
import { LrtsAdapter } from './lrts'
import type { AudioEpisode } from '../types'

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

// /category 实测 data[0] 有 ablumnTypeList / hotCategory / bookTypeList / otherList 四个分类池。
// 老的 `tabList` 字段名不存在。
const CATEGORY_NUXT = `(function(){
return {
  layout: "default",
  data: [{
    ablumnTypeList: [
      { id: 5176, name: "文学佳作", type: 1 },
      { id: 5177, name: "人文历史", type: 1 }
    ],
    hotCategory: [
      { id: 5178, name: "儿童", type: 1 }
    ],
    bookTypeList: [
      { id: 5176, name: "文学佳作", type: 1 }  // 重复 id，用于验证去重
    ],
    otherList: []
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

// /boutique/list 实测 data[0] = { ids: string[], list: BookItem[] }。
// BookItem 字段比 bookDetail 少，只有 cover/name/author/announcer/playCount/recReason/tags/typeName/desc。
// 旧的 fixture 写了 bannerList/limitedFreeList/recommendList/subTypeRecommendList 都是误读 spec 的产物。
const HOME_NUXT = `(function(){
return {
  layout: "default",
  data: [{
    ids: ["61752466", "39796858", "95181566"],
    list: [
      {
        id: 61752466,
        name: "史上最强赘婿",
        author: "沉默的糕点",
        announcer: "五道口有声剧社",
        cover: "https://bookpic.lrts.me/61752466.png",
        desc: "穿越变吃软饭的赘婿",
        playCount: 316282900,
        recReason: "高智商装叉打脸爽文",
        tags: [],
        typeName: "武侠仙侠",
        baseEntityType: 1,
        entityType: 1,
        entityId: 61752466,
        payType: 1,
        strategy: 1
      },
      {
        id: 39796858,
        name: "仙逆",
        author: "耳根",
        announcer: "曲中人工作室",
        cover: "https://bookpic.lrts.me/39796858.png",
        desc: "顺为凡，逆则仙",
        playCount: 12345,
        recReason: "修仙经典",
        tags: [],
        typeName: "武侠仙侠"
      },
      {
        id: 95181566,
        name: "蛊真人",
        author: "蛊真人",
        cover: "https://bookpic.lrts.me/95181566.png",
        desc: "养蛊炼蛊",
        playCount: 183722914,
        recReason: "暗黑反派流",
        tags: [],
        typeName: "玄幻奇幻"
      }
    ]
  }],
  fetch: {}, error: null, state: {}, serverRendered: true, routePath: "/boutique/list"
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
    expect(show.medium).toBe('audiobook') // fatherTypeName === '有声小说'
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
  it('调 getBookMenu 分页接口 → 解析 list（顶层） + sections（总集数） + hasMore', async () => {
    const adapter = makeAdapter('{}')
    const spy = vitest.spyOn(adapter as any, 'fetchText')
    spy.mockImplementation(async (url: string) => {
      if (url.includes('/ajax/getBookMenu')) {
        expect(url).toContain('bookId=61752466')
        expect(url).toContain('pageNum=1')
        expect(url).toContain('pageSize=50')
        expect(url).toContain('sortType=0')
        // 真实返回结构：list 在顶层，data 为 null，sections 是总集数
        return JSON.stringify({
          status: 0,
          data: null,
          bookId: 61752466,
          sections: 2165,
          userType: 0,
          list: [
            { id: 6175246600010001, sectionId: '6175246600010001', section: 1, name: '第1集 穿越了', length: 507, size: '3064798', lastModify: '1785476478000', state: 1, plays: 0, tmeId: '1182759093', cantListen: 0 },
            { id: 6175246600010002, sectionId: '6175246600010002', section: 2, name: '第2集 豪门', length: 486, size: '2947753', lastModify: '1785476502000', state: 1, plays: 100, tmeId: '1182785916', cantListen: 0 },
          ],
        })
      }
      return ''
    })

    const result = await adapter.fetchEpisodes('lrts:61752466', 1, 50)
    expect(result.episodes).toHaveLength(2)
    expect(result.episodes[0].id).toBe('6175246600010001')
    expect(result.episodes[0].title).toBe('第1集 穿越了')
    expect(result.episodes[0].section).toBe(1)
    expect(result.episodes[0].entityType).toBe(3)
    expect(result.episodes[0].durationSec).toBe(507)
    expect(result.total).toBe(2165) // sections
    expect(result.hasMore).toBe(true) // 1*50 < 2165
  })

  it('最后一页 hasMore=false', async () => {
    const adapter = makeAdapter('{}')
    const spy = vitest.spyOn(adapter as any, 'fetchText')
    spy.mockImplementation(async (url: string) => {
      if (url.includes('/ajax/getBookMenu')) {
        return JSON.stringify({ status: 0, data: null, sections: 30, list: [] })
      }
      return ''
    })
    const result = await adapter.fetchEpisodes('lrts:1', 1, 50)
    expect(result.hasMore).toBe(false) // 1*50 >= 30
    expect(result.episodes).toEqual([])
  })

  it('缺 list → 返回空数组', async () => {
    const adapter = makeAdapter(JSON.stringify({ status: 0, data: null, sections: 0 }))
    const result = await adapter.fetchEpisodes('lrts:1')
    expect(result.episodes).toEqual([])
    expect(result.total).toBe(0)
    expect(result.hasMore).toBe(false)
  })

  it('接口失败（status !== 0）抛错', async () => {
    const adapter = makeAdapter(JSON.stringify({ status: 500, msg: '服务异常' }))
    await expect(adapter.fetchEpisodes('lrts:1')).rejects.toThrowError(/服务异常/)
  })

  it('VIP 派生：payType=2 且 buy≠1 → isVip=true；buy=1 已购 → isVip=false；payType=0 免费 → isVip=false', async () => {
    const adapter = makeAdapter('{}')
    const spy = vitest.spyOn(adapter as any, 'fetchText')
    spy.mockImplementation(async (url: string) => {
      if (url.includes('/ajax/getBookMenu')) {
        return JSON.stringify({
          status: 0,
          data: null,
          bookId: 29513169,
          sections: 10,
          userType: 0,
          list: [
            // section 1：免费（payType=0）
            { id: 2951316900010004, sectionId: '2951316900010004', section: 1, name: '001-免费', length: 482, payType: 0, buy: 0, cantListen: 0 },
            // section 5：VIP 锁定（payType=2，未购买）
            { id: 2951316900010008, sectionId: '2951316900010008', section: 5, name: '005-VIP', length: 337, payType: 2, buy: 0, cantListen: 0 },
            // section 6：付费但已购买（payType=2，buy=1）→ 不锁定
            { id: 2951316900010009, sectionId: '2951316900010009', section: 6, name: '006-已购', length: 473, payType: 2, buy: 1, cantListen: 0 },
          ],
        })
      }
      return ''
    })

    const result = await adapter.fetchEpisodes('lrts:29513169', 1, 50)
    expect(result.episodes).toHaveLength(3)
    expect(result.episodes[0].isVip).toBe(false) // payType=0 免费
    expect(result.episodes[1].isVip).toBe(true) // payType=2 未购买 → VIP 锁定
    expect(result.episodes[2].isVip).toBe(false) // payType=2 已购买 → 不锁定
    // cantListen 是 API 原始字段（实测恒为 0），isVip 才是 UI 锁信号
    expect(result.episodes[0].cantListen).toBe(0)
    expect(result.episodes[1].cantListen).toBe(0)
  })
})

describe('LrtsAdapter.fetchCategories', () => {
  it('调 /ajax/getCategory → 解析 bookTypeList + labelTypeList + ablumnTypeList + hotCategory', async () => {
    const adapter = makeAdapter('{}')
    const spy = vitest.spyOn(adapter as any, 'fetchText')
    spy.mockImplementation(async (url: string) => {
      if (url.includes('/ajax/getCategory')) {
        return JSON.stringify({
          status: 0,
          data: {
            hotCategory: { id: 999, name: '热门频道', subList: [{ id: 998, name: '儿童故事' }] },
            labelTypeList: [
              { id: 9011, name: '男频', type: 1 },
              { id: 9012, name: '女频', type: 1 },
            ],
            ablumnTypeList: [
              { id: 1000, name: '主播节目', type: 0, subList: [{ id: 3091, name: '情感' }, { id: 3088, name: '脱口秀' }] },
            ],
            bookTypeList: [
              { id: 6, name: '儿童', subList: [{ id: 63, name: '益智故事' }, { id: 3027, name: '儿童文学' }] },
              { id: 1, name: '有声小说', subList: [{ id: 11, name: '玄幻奇幻' }, { id: 14, name: '武侠仙侠' }] },
            ],
          },
        })
      }
      return ''
    })
    const cats = await adapter.fetchCategories()
    // bookTypeList(2) + labelTypeList(2) + ablumnTypeList(1) + hotCategory(1) = 6
    expect(cats).toHaveLength(6)
    // 顺序：bookTypeList 在前
    expect(cats[0].name).toBe('儿童')
    expect(cats[0].subList).toHaveLength(2)
    expect(cats[0].subList![0].name).toBe('益智故事')
    expect(cats[1].name).toBe('有声小说')
    expect(cats[2].name).toBe('男频') // labelTypeList
    expect(cats[3].name).toBe('女频')
    expect(cats[4].name).toBe('主播节目') // ablumnTypeList
    expect(cats[5].name).toBe('热门频道')
  })

  it('空数据 → 空数组', async () => {
    const adapter = makeAdapter(JSON.stringify({ status: 0, data: {} }))
    expect(await adapter.fetchCategories()).toEqual([])
  })
})

describe('LrtsAdapter.fetchCategoryBooks', () => {
  it('调 /ajax/getResourceList → 分类书籍分页（data.books + data.bookCount）', async () => {
    const adapter = makeAdapter('{}')
    const spy = vitest.spyOn(adapter as any, 'fetchText')
    spy.mockImplementation(async (url: string) => {
      if (url.includes('/ajax/getResourceList')) {
        expect(url).toContain('entityId=80')
        expect(url).toContain('entityType=1')
        expect(url).toContain('pageNum=1')
        expect(url).toContain('pageSize=20')
        expect(url).toContain('dsize=20')
        expect(url).toContain('showFilters=1')
        // 真实结构：books 在顶层（不在 data 里），总数是顶层 bookCount
        return JSON.stringify({
          status: 0,
          apiStatus: 0,
          bookCount: 45,
          bookIds: [1001, 1002],
          books: [
            { id: 1001, name: '分类书1', author: '作者A', cover: 'x', recReason: '推荐' },
            { id: 1002, name: '分类书2', author: '作者B', cover: 'y', recReason: '热门' },
          ],
          filters: [],
        })
      }
      return ''
    })
    const result = await adapter.fetchCategoryBooks(80, 1, 20)
    expect(result.books).toHaveLength(2)
    expect(result.books[0].name).toBe('分类书1')
    expect(result.books[0].recReason).toBe('推荐')
    expect(result.total).toBe(45) // bookCount
    expect(result.hasMore).toBe(true) // 1*20 < 45
  })

  it('最后一页 hasMore=false', async () => {
    const adapter = makeAdapter(JSON.stringify({ status: 0, bookCount: 10, books: [] }))
    const result = await adapter.fetchCategoryBooks(80, 1, 20)
    expect(result.hasMore).toBe(false)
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
  it('解析 boutique 列表 → featuredBooks（playCount → plays，recReason 透传）', async () => {
    const home = await makeAdapter(wrapHtml(HOME_NUXT)).fetchHomeFeed()

    // /boutique/list 不带 bannerList（轮播在 / 首页），banners 恒空
    expect(home.banners).toEqual([])
    // /boutique/list 不带 subTypeRecommendList，sections 恒空
    expect(home.sections).toEqual([])

    // featuredBooks 从 list 映射
    expect(home.featuredBooks).toHaveLength(3)
    expect(home.featuredBooks.map(b => b.id)).toEqual([61752466, 39796858, 95181566])

    const first = home.featuredBooks[0]
    expect(first.name).toBe('史上最强赘婿')
    expect(first.author).toBe('沉默的糕点')
    expect(first.announcer).toBe('五道口有声剧社')
    expect(first.cover).toBe('https://bookpic.lrts.me/61752466.png')
    expect(first.desc).toBe('穿越变吃软饭的赘婿')
    // playCount → plays
    expect(first.plays).toBe(316282900)
    expect(first.recReason).toBe('高智商装叉打脸爽文')
    expect(first.typeName).toBe('武侠仙侠')
    // /boutique/list 不带 length/sections/feeType/state
    expect(first.length).toBeUndefined()
    expect(first.sections).toBeUndefined()
    expect(first.feeType).toBeUndefined()

    // 第二本：缺 recReason 时不应爆，recReason 留 undefined
    expect(home.featuredBooks[1].recReason).toBe('修仙经典')
    // 第三本：缺 announcer
    expect(home.featuredBooks[2].announcer).toBeUndefined()
  })

  it('list 项缺 id → 跳过该项，其他正常', async () => {
    const html = wrapHtml(`(function(){
return { data: [{
  ids: ["1", "2"],
  list: [
    { id: 1, name: "好书", author: "作者A", cover: "x", playCount: 100 },
    { name: "无 id 项" },                 // 应跳过
    { id: 0, name: "id=0 也跳过" },        // 应跳过
    { id: 2, name: "另一本好书", author: "作者B", cover: "y" }
  ]
}] }
})()`)
    const home = await makeAdapter(html).fetchHomeFeed()
    expect(home.featuredBooks).toHaveLength(2)
    expect(home.featuredBooks.map(b => b.id)).toEqual([1, 2])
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
  it('调 getListenPath 拿签名 CDN 直链（entityId/section 拼参，解析 data.path）', async () => {
    const PLAY_URL = 'https://vb.stream.tencentmusic.com/long/C200002m5sqf0eyoHq.m4a?uid=190004275&vkey=abc123&ttl=86400000'
    // 拦截 fetchText：/getListenPath 返回签名 URL，其他路径走真实 HTML
    const realHttp = new FakeHttp(JSON.stringify({ code: 0, data: { path: PLAY_URL } }))
    const adapter = new LrtsAdapter(realHttp as any)
    const spy = vitest.spyOn(adapter as any, 'fetchText')
    spy.mockImplementation(async (url: string, _headers: any) => {
      if (url.includes('/ajax/getListenPath')) {
        // 校验拼参是否正确
        expect(url).toContain('entityId=61752466')
        expect(url).toContain('entityType=3')
        expect(url).toContain('opType=1')
        expect(url).toContain('sections=%5B1%5D') // [1] URL 编码
        expect(url).toContain('type=0')
        expect(url).toContain('id=6175246600010001')
        expect(url).toContain('section=1')
        return JSON.stringify({ code: 0, data: { path: PLAY_URL } })
      }
      return realHttp.body
    })

    const episode: AudioEpisode = {
      id: '6175246600010001',
      showId: 'lrts:61752466',
      title: '第1集',
      audioUrl: '',
      mimeType: 'audio/mpeg',
      section: 1,
      entityType: 3,
    }
    const result = await adapter.fetchPlayUrl(episode)
    expect(result).toBe(PLAY_URL)
  })

  it('缺 section 抛错（无法拼 getListenPath 参数）', async () => {
    const adapter = makeAdapter('{}')
    const episode: AudioEpisode = {
      id: '6175246600010001',
      showId: 'lrts:61752466',
      title: '第1集',
      audioUrl: '',
      mimeType: 'audio/mpeg',
      // section 缺失
    }
    await expect(adapter.fetchPlayUrl(episode)).rejects.toThrowError(/缺少 section/)
  })

  it('接口失败（code !== 0）抛错', async () => {
    const adapter = makeAdapter(JSON.stringify({ code: 403, msg: '鉴权失败' }))
    const episode: AudioEpisode = {
      id: '6175246600010001',
      showId: 'lrts:61752466',
      title: '第1集',
      audioUrl: '',
      mimeType: 'audio/mpeg',
      section: 1,
      entityType: 3,
    }
    await expect(adapter.fetchPlayUrl(episode)).rejects.toThrowError(/鉴权失败/)
  })

  it('返回缺 path 抛错', async () => {
    const adapter = makeAdapter(JSON.stringify({ code: 0, data: {} }))
    const episode: AudioEpisode = {
      id: '6175246600010001',
      showId: 'lrts:61752466',
      title: '第1集',
      audioUrl: '',
      mimeType: 'audio/mpeg',
      section: 1,
      entityType: 3,
    }
    await expect(adapter.fetchPlayUrl(episode)).rejects.toThrowError(/缺少播放路径/)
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
