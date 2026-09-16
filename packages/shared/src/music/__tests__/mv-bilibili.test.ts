import { describe, it, expect, beforeEach } from 'vitest'
import { setPlatformHttp } from '../../core/http'
import { invalidateWbiKeys } from '../../core/wbi-sign'
import type { HttpRequestOptions, HttpResponse } from '../../core/types'
import { scoreBiliMvCandidate, searchBilibiliMvCandidates, getBilibiliMvFallback } from '../mv-bilibili'

// 按路由打桩的 HttpClient：url 片段 → 响应 JSON；未命中片段返回 404 JSON
function makeStub(routes: Array<{ match: string, body: any }>) {
  return {
    async request<T = any>(opts: HttpRequestOptions): Promise<HttpResponse<T>> {
      const hit = routes.find(r => opts.url.includes(r.match))
      return { data: hit ? hit.body : { code: 404, message: 'no route' }, statusCode: 200 } as HttpResponse<T>
    },
  }
}

const NAV_FIXTURE = {
  code: 0,
  data: {
    wbi_img: {
      img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
      sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
    },
  },
}

const SEARCH_FIXTURE = {
  code: 0,
  data: {
    numResults: 3,
    page: 1,
    result: [
      // 翻唱：题名全命中但被罚分，且播放量更低，应排在官方 MV 之后
      { bvid: 'BVcover1', title: '晴天 翻唱 cover', author: '路人UP主', play: 100, duration: '4:30', pic: 'p3' },
      // 官方 MV：题名含歌名+歌手+MV，播放量最高
      { bvid: 'BVofficial', title: '周杰伦<em class="keyword">晴天</em> MV【官方完整版】', author: '周杰伦', play: 99999, duration: '4:29', pic: 'p1' },
      // 演唱会现场：题名命中但不是 MV 形态
      { bvid: 'BVlive1', title: '晴天 现场版 Live', author: '周杰伦', play: 50000, duration: '5:10', pic: 'p2' },
    ],
  },
}

const VIEW_FIXTURE = {
  code: 0,
  data: {
    bvid: 'BVofficial',
    cid: 123456,
    title: '周杰伦 晴天 MV【官方完整版】',
    pic: 'http://i0.hdslb.com/cover.jpg',
    duration: 269,
    owner: { name: '周杰伦' },
  },
}

const PLAYURL_720_FIXTURE = {
  code: 0,
  data: { quality: 64, durl: [{ url: 'http://upos-sz-mirror08c.bilivideo.com/media/hls/seg.mp4' }] },
}

describe('scoreBiliMvCandidate（纯函数）', () => {
  it('歌名+歌手+MV 全命中得分最高', () => {
    const best = scoreBiliMvCandidate({ title: '晴天 MV 官方版', author: '周杰伦' }, '晴天', '周杰伦')
    const partial = scoreBiliMvCandidate({ title: '晴天 现场版', author: '路人' }, '晴天', '周杰伦')
    expect(best).toBeGreaterThan(partial)
  })

  it('翻唱/伴奏重罚到负分', () => {
    expect(scoreBiliMvCandidate({ title: '晴天 翻唱', author: '路人' }, '晴天', '周杰伦')).toBeLessThan(0)
    expect(scoreBiliMvCandidate({ title: '晴天 钢琴版伴奏', author: '路人' }, '晴天', '周杰伦')).toBeLessThan(0)
  })

  it('完全无关得 0 分', () => {
    expect(scoreBiliMvCandidate({ title: '美食探店', author: '吃货' }, '晴天', '周杰伦')).toBe(0)
  })
})

describe('searchBilibiliMvCandidates', () => {
  beforeEach(() => {
    invalidateWbiKeys()
    setPlatformHttp({ client: makeStub([{ match: '/wbi/search/type', body: SEARCH_FIXTURE }, { match: '/web-interface/nav', body: NAV_FIXTURE }]) } as any)
  })

  it('清洗 <em> 标签并按打分+播放量排序（官方 MV 第一，翻唱垫底）', async () => {
    const list = await searchBilibiliMvCandidates('晴天', '周杰伦')
    expect(list.map(c => c.bvid)).toEqual(['BVofficial', 'BVlive1', 'BVcover1'])
    expect(list[0].title).not.toContain('<em')
    expect(list[0].title).toContain('晴天')
    expect(list[0].duration).toBe(269) // 4:29 → 秒
  })

  it('搜索风控（code!=0）返回空数组不抛出', async () => {
    setPlatformHttp({ client: makeStub([{ match: '/web-interface/nav', body: NAV_FIXTURE }, { match: '/wbi/search/type', body: { code: -412 } }]) } as any)
    await expect(searchBilibiliMvCandidates('晴天', '周杰伦')).resolves.toEqual([])
  })
})

describe('getBilibiliMvFallback', () => {
  beforeEach(() => {
    invalidateWbiKeys()
  })

  function stubAll(extra: Array<{ match: string, body: any }> = []) {
    setPlatformHttp({
      client: makeStub([
        { match: '/web-interface/nav', body: NAV_FIXTURE },
        { match: '/wbi/search/type', body: SEARCH_FIXTURE },
        { match: '/web-interface/view', body: VIEW_FIXTURE },
        { match: '/x/player/playurl', body: PLAYURL_720_FIXTURE },
        ...extra,
      ]),
    } as any)
  }

  it('端到端：搜索选优 → view 拿 cid → playurl 出直链，包装成 MvDetail', async () => {
    stubAll()
    const d = await getBilibiliMvFallback({ title: '晴天', artist: '周杰伦', duration: 269 })
    expect(d).not.toBeNull()
    expect(d!.id).toBe('bili:BVofficial')
    expect(d!.name).toContain('晴天')
    expect(d!.artist).toBe('周杰伦')
    expect(Object.keys(d!.urls)).toEqual(['720'])
    // http → https 升级（netease 同款约定）
    expect(d!.urls['720']).toMatch(/^https:\/\//)
  })

  it('时长窗优先：top1 超窗时改选时长接近的候选', async () => {
    // SEARCH_FIXTURE 里官方 MV 4:29(269s)；把官方 MV 换成 10 分钟现场让 top1 超窗
    const searchLong = {
      ...SEARCH_FIXTURE,
      data: {
        ...SEARCH_FIXTURE.data,
        result: [
          { bvid: 'BVlong', title: '晴天 MV 合集', author: '周杰伦', play: 99999, duration: '12:00', pic: 'p9' },
          { bvid: 'BVofficial', title: '晴天 MV', author: '周杰伦', play: 88888, duration: '4:29', pic: 'p1' },
        ],
      },
    }
    setPlatformHttp({
      client: makeStub([
        { match: '/web-interface/nav', body: NAV_FIXTURE },
        { match: '/wbi/search/type', body: searchLong },
        { match: '/web-interface/view', body: VIEW_FIXTURE },
        { match: '/x/player/playurl', body: PLAYURL_720_FIXTURE },
      ]),
    } as any)
    const d = await getBilibiliMvFallback({ title: '晴天', artist: '周杰伦', duration: 269 })
    expect(d!.id).toBe('bili:BVofficial')
  })

  it('html5 playurl 无 durl 时回退 wbi 接口取流', async () => {
    setPlatformHttp({
      client: makeStub([
        { match: '/web-interface/nav', body: NAV_FIXTURE },
        { match: '/wbi/search/type', body: SEARCH_FIXTURE },
        { match: '/web-interface/view', body: VIEW_FIXTURE },
        { match: '/x/player/playurl', body: { code: 0, data: { durl: [] } } },
        { match: '/wbi/playurl', body: { code: 0, data: { quality: 32, durl: [{ url: 'https://cdn.example.com/fallback.mp4' }] } } },
      ]),
    } as any)
    const d = await getBilibiliMvFallback({ title: '晴天', artist: '周杰伦' })
    expect(d).not.toBeNull()
    expect(Object.keys(d!.urls)).toEqual(['480'])
  })

  it('搜索空结果 / view 失败 / 全部取流失败 → null 不抛出', async () => {
    setPlatformHttp({ client: makeStub([{ match: '/web-interface/nav', body: NAV_FIXTURE }, { match: '/wbi/search/type', body: { code: 0, data: { result: [] } } }]) } as any)
    await expect(getBilibiliMvFallback({ title: '冷门歌', artist: '路人' })).resolves.toBeNull()

    setPlatformHttp({
      client: makeStub([
        { match: '/web-interface/nav', body: NAV_FIXTURE },
        { match: '/wbi/search/type', body: SEARCH_FIXTURE },
        { match: '/web-interface/view', body: { code: -404 } },
      ]),
    } as any)
    await expect(getBilibiliMvFallback({ title: '晴天', artist: '周杰伦' })).resolves.toBeNull()

    setPlatformHttp({
      client: makeStub([
        { match: '/web-interface/nav', body: NAV_FIXTURE },
        { match: '/wbi/search/type', body: SEARCH_FIXTURE },
        { match: '/web-interface/view', body: VIEW_FIXTURE },
        { match: '/x/player/playurl', body: { code: 0, data: {} } },
        { match: '/wbi/playurl', body: { code: 0, data: {} } },
      ]),
    } as any)
    await expect(getBilibiliMvFallback({ title: '晴天', artist: '周杰伦' })).resolves.toBeNull()
  })

  it('空歌名直接 null，不发任何请求', async () => {
    stubAll()
    await expect(getBilibiliMvFallback({ title: '  ' })).resolves.toBeNull()
  })
})
