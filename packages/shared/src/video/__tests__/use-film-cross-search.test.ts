// 跨源聚合搜索引擎单测（批次 B）：逐源死线 / 多页抓取 / 相关性过滤 / flight 语义 / 截断。
// mock 模式与 use-film-guards.test.ts 一致：只替换 createAdapter，store 走真实实现。
//
// 两条测试数据纪律：
// 1. 模块级 inflightRounds 跨用例存活——每个用例用**唯一关键词**，防止上一轮未收尾的
//    轮次被本用例跟随（fake timers 下死线永不触发的僵尸轮次会让跟随者挂到兜底超时）；
// 2. 白名单源站（t1）的结果会被相关性过滤——非过滤主题的用例 vod 名必须含关键词。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

// 站点 id → stub adapter（每个用例自装 search 实现；未装的站点返回无能力 adapter）
const stubAdapters = new Map<string, any>()
vi.mock('@zplayer/shared/video', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    createAdapter: (site: { id: string }) => stubAdapters.get(site.id)
      ?? { capabilities: { categories: false, list: false, detail: false, playUrl: false, search: false } },
  }
})

import { useFilm } from '../composables/useFilm'
import { useSiteStore } from '../stores/site'
import type { Site } from '../stores/site'

const SEARCH_CAP = { categories: false, list: false, detail: false, playUrl: false, search: true }

function addSites(defs: Array<{ id: string, type?: Site['type'] }>) {
  const store = useSiteStore()
  store.importSites(defs.map(d => ({
    id: d.id,
    name: `源${d.id}`,
    url: `https://${d.id}.invalid`,
    type: d.type ?? 't1',
    enabled: true,
  })))
  store.setCurrentSite(defs[0]!.id)
}

function stubSearch(id: string, impl: (kw: string, page: number) => Promise<any>) {
  stubAdapters.set(id, { capabilities: SEARCH_CAP, search: impl })
}

/** 名字带关键词前缀的 vod（t1 白名单源不被相关性过滤误杀） */
const kvod = (kw: string, id: string) => ({ id, name: `${kw}·${id}`, pic: '' })

beforeEach(() => {
  setActivePinia(createPinia())
  stubAdapters.clear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('逐源死线：一慢全空 → 已完成源并集', () => {
  it('慢源被死线掐掉（timedOut outcome），快源结果保留——不传 opts 的旧调用方同享新语义', async () => {
    vi.useFakeTimers()
    addSites([{ id: 'fast' }, { id: 'slow' }])
    stubSearch('fast', async () => ({ page: 1, pageCount: 1, total: 1, list: [kvod('deadline', 'f1')] }))
    stubSearch('slow', () => new Promise(() => {})) // 永不返回

    const film = useFilm()
    const p = film.crossSourceSearch('deadline', { perSourceTimeoutMs: 1000 })
    await vi.advanceTimersByTimeAsync(1100)
    const hits = await p
    expect(hits.map(h => h.video.id)).toEqual(['f1'])
  })

  it('onSource 逐源结算即推：ok / timedOut 区分', async () => {
    vi.useFakeTimers()
    addSites([{ id: 'fast' }, { id: 'slow' }])
    stubSearch('fast', async () => ({ page: 1, pageCount: 1, total: 1, list: [kvod('outcome', 'f1')] }))
    stubSearch('slow', () => new Promise(() => {}))

    const film = useFilm()
    const outcomes: any[] = []
    const p = film.crossSourceSearch('outcome', {
      perSourceTimeoutMs: 1000,
      onSource: o => outcomes.push(o),
    })
    await vi.advanceTimersByTimeAsync(1100)
    await p
    const fast = outcomes.find(o => o.siteId === 'fast')
    const slow = outcomes.find(o => o.siteId === 'slow')
    expect(fast?.ok).toBe(true)
    expect(slow?.ok).toBe(false)
    expect(slow?.timedOut).toBe(true)
    expect(slow?.error).toContain('超时')
  })

  it('源抛错收敛为 {ok:false} outcome，不废整轮', async () => {
    addSites([{ id: 'good' }, { id: 'bad' }])
    stubSearch('good', async () => ({ page: 1, pageCount: 1, total: 1, list: [kvod('throwing', 'g1')] }))
    stubSearch('bad', async () => { throw new Error('network boom') })

    const film = useFilm()
    const outcomes: any[] = []
    const hits = await film.crossSourceSearch('throwing', { onSource: o => outcomes.push(o) })
    expect(hits.map(h => h.video.id)).toEqual(['g1'])
    expect(outcomes.find(o => o.siteId === 'bad')).toMatchObject({ ok: false, error: 'network boom' })
  })

  it('signal abort：立即返回已完成源并集（不是空）', async () => {
    vi.useFakeTimers()
    addSites([{ id: 'a' }, { id: 'b' }])
    stubSearch('a', async () => ({ page: 1, pageCount: 1, total: 1, list: [kvod('aborting', 'a1')] }))
    stubSearch('b', () => new Promise(() => {}))

    const film = useFilm()
    const controller = new AbortController()
    const p = film.crossSourceSearch('aborting', { perSourceTimeoutMs: 60_000, signal: controller.signal })
    await vi.advanceTimersByTimeAsync(50) // a 已结算
    controller.abort()
    const hits = await p
    expect(hits.map(h => h.video.id)).toEqual(['a1'])
  })

  it('signal 不进网络轮次：发起方 abort 后轮次继续跑完，后来者搭同一轮拿完整终值', async () => {
    vi.useFakeTimers()
    addSites([{ id: 'slowok' }])
    const kw = 'abort-continue'
    stubSearch('slowok', async () => {
      await new Promise(r => setTimeout(r, 2000))
      return { page: 1, pageCount: 1, total: 1, list: [kvod(kw, 's1')] }
    })

    const film = useFilm()
    const controller = new AbortController()
    const p1 = film.crossSourceSearch(kw, { signal: controller.signal })
    await vi.advanceTimersByTimeAsync(100)
    controller.abort()
    expect(await p1).toEqual([]) // abort 时无源完成，快照为空
    // abort 不摘 inflight：轮次继续跑，第二个调用者搭同一轮
    const p2 = film.crossSourceSearch(kw)
    await vi.advanceTimersByTimeAsync(2000)
    expect((await p2).map(h => h.video.id)).toEqual(['s1'])
  })

  it('跟随者的网络轮次参数被忽略（perSourceTimeoutMs 跟发起方走）', async () => {
    vi.useFakeTimers()
    addSites([{ id: 'slowone' }])
    const kw = 'follower-params'
    stubSearch('slowone', async () => {
      await new Promise(r => setTimeout(r, 4000))
      return { page: 1, pageCount: 1, total: 1, list: [kvod(kw, 's1')] }
    })

    const film = useFilm()
    const p1 = film.crossSourceSearch(kw) // 发起方：默认 10s 源死线
    const p2 = film.crossSourceSearch(kw, { perSourceTimeoutMs: 100 }) // 跟随者：短死线应被忽略
    let p2Settled = false
    p2.then(() => { p2Settled = true })
    await vi.advanceTimersByTimeAsync(100)
    expect(p2Settled).toBe(false) // 跟随者没吃自己的 100ms 死线（网络轮次参数不随跟随者变）
    await vi.advanceTimersByTimeAsync(4000)
    expect((await p1).map(h => h.video.id)).toEqual(['s1'])
    expect((await p2).map(h => h.video.id)).toEqual(['s1'])
  })

  it('死线触发时保留已完成页的结果（ok:false 但 list 非空——首页成果不连坐丢弃）', async () => {
    vi.useFakeTimers()
    addSites([{ id: 'slowpage' }])
    const kw = 'partial'
    stubSearch('slowpage', async (_k, page) => {
      if (page === 1) return { page: 1, pageCount: 2, total: 2, list: [kvod(kw, 'p1')] }
      await new Promise(() => {}) // 第 2 页永不返回
    })

    const film = useFilm()
    const outcomes: any[] = []
    const p = film.crossSourceSearch(kw, { perSourceTimeoutMs: 1000, onSource: o => outcomes.push(o) })
    await vi.advanceTimersByTimeAsync(1100)
    await p
    const o = outcomes.find(x => x.siteId === 'slowpage')
    expect(o?.timedOut).toBe(true)
    expect(o?.ok).toBe(false)
    expect(o?.list.map((h: any) => h.video.id)).toEqual(['p1'])
  })

  it('跟随者搭上发起方 abort 后仍在跑的轮次：不挂死，兜底超时拿已完成并集', async () => {
    vi.useFakeTimers()
    addSites([{ id: 'a' }, { id: 'b' }])
    stubSearch('a', async () => ({ page: 1, pageCount: 1, total: 1, list: [kvod('zombie', 'a1')] }))
    stubSearch('b', () => new Promise(() => {}))

    const film = useFilm()
    const controller = new AbortController()
    const p1 = film.crossSourceSearch('zombie', { perSourceTimeoutMs: 1000, signal: controller.signal })
    const p2 = film.crossSourceSearch('zombie', { perSourceTimeoutMs: 1000 }) // 跟随者，无 signal
    await vi.advanceTimersByTimeAsync(50)
    controller.abort() // 发起方提前返回；轮次因 fake timer 死线未触发而成为僵尸
    expect((await p1).map(h => h.video.id)).toEqual(['a1'])
    // 跟随者兜底 = max(8s, 1s+1.5s) + 1.5s = 9.5s——到点拿快照而不是永远挂起
    await vi.advanceTimersByTimeAsync(9500)
    expect((await p2).map(h => h.video.id)).toEqual(['a1'])
  })
})

describe('多页抓取', () => {
  it('pageCount=3 → 抓 3 页合并；单页失败只丢该页', async () => {
    addSites([{ id: 'paged' }])
    const kw = 'multipage'
    const pages: Record<number, any> = {
      1: { page: 1, pageCount: 3, total: 3, list: [kvod(kw, 'p1')] },
      2: { page: 2, pageCount: 3, total: 3, list: [kvod(kw, 'p2')] },
      3: { page: 3, pageCount: 3, total: 3, list: [kvod(kw, 'p3')] },
    }
    let asked = 0
    stubSearch('paged', async (_k, page) => {
      asked++
      if (page === 2) throw new Error('page2 boom')
      return pages[page]
    })

    const film = useFilm()
    const hits = await film.crossSourceSearch(kw)
    expect(asked).toBe(3)
    expect(hits.map(h => h.video.id).sort()).toEqual(['p1', 'p3'])
  })

  it('pageCount 缺失 / 0 / 1 → 只抓 1 页；pageCount 超上限钳到 3', async () => {
    addSites([{ id: 'one' }, { id: 'zero' }, { id: 'huge' }])
    const kw = 'pageclamp'
    stubSearch('one', async () => ({ page: 1, list: [kvod(kw, 'o1')] }) as any)
    stubSearch('zero', async () => ({ page: 1, pageCount: 0, total: 1, list: [kvod(kw, 'z1')] }))
    stubSearch('huge', async (_k, page) => ({
      page, pageCount: 99, total: 99,
      list: [kvod(kw, `h${page}`)],
    }))

    const film = useFilm()
    const hits = await film.crossSourceSearch(kw)
    const ids = hits.map(h => h.video.id).sort()
    expect(ids).toEqual(['h1', 'h2', 'h3', 'o1', 'z1'])
  })

  it('同片跨页重复按 (siteId,id) 源内去重', async () => {
    addSites([{ id: 'dup' }])
    const kw = 'dedup'
    stubSearch('dup', async (_k, page) => ({
      page, pageCount: 2, total: 3,
      list: page === 1 ? [kvod(kw, 'd1'), kvod(kw, 'd2')] : [kvod(kw, 'd1'), kvod(kw, 'd3')],
    }))

    const film = useFilm()
    const hits = await film.crossSourceSearch(kw)
    expect(hits.map(h => h.video.id).sort()).toEqual(['d1', 'd2', 'd3'])
  })

  it('每源上限 60（合并去重后截断）', async () => {
    addSites([{ id: 'big' }])
    const kw = 'percap'
    stubSearch('big', async () => ({
      page: 1, pageCount: 1, total: 70,
      list: Array.from({ length: 70 }, (_, i) => kvod(kw, `v${i}`)),
    }))

    const film = useFilm()
    const hits = await film.crossSourceSearch(kw)
    expect(hits).toHaveLength(60)
  })
})

describe('相关性过滤', () => {
  it('t1（白名单）无关条目被滤（宁空勿错）；bilibili 不过滤；relevance off 全关', async () => {
    addSites([{ id: 'cms' }, { id: 'bili', type: 'bilibili' }, { id: 'cms2' }])
    stubSearch('cms', async () => ({ page: 1, pageCount: 1, total: 1, list: [{ id: 'x1', name: '爸爸去哪儿', pic: '' }] }))
    stubSearch('bili', async () => ({ page: 1, pageCount: 1, total: 1, list: [{ id: 'x1', name: '爸爸去哪儿', pic: '' }] }))
    stubSearch('cms2', async () => ({ page: 1, pageCount: 1, total: 1, list: [{ id: 'x1', name: '爸爸去哪儿', pic: '' }] }))

    const film = useFilm()
    const hits = await film.crossSourceSearch('摔跤吧！爸爸')
    // cms/cms2 被滤空，bilibili 保留（相关视频标题常不含关键词，过滤会误杀）
    expect(hits.map(h => h.sourceId)).toEqual(['bili'])

    // 换源链口径：宁滥勿缺（关键词不同避免 flight 命中上一轮）
    const hitsOff = await film.crossSourceSearch('摔跤吧！爸爸 off', { relevance: 'off' })
    expect(hitsOff.map(h => h.sourceId).sort()).toEqual(['bili', 'cms', 'cms2'])
  })
})

describe('single-flight 语义', () => {
  it('同关键词并发只打一轮网络；回调只归发起方，跟随者收不到', async () => {
    addSites([{ id: 's1' }])
    const kw = 'flight-kw'
    let asked = 0
    stubSearch('s1', async () => {
      asked++
      return { page: 1, pageCount: 1, total: 1, list: [kvod(kw, 'f1')] }
    })

    const film = useFilm()
    const originatorCalls: any[] = []
    const followerCalls: any[] = []
    // 发起方先启动（同步段进 inflight），跟随者第二个调——共享网络轮次
    const p1 = film.crossSourceSearch(kw, { onSource: o => originatorCalls.push(o) })
    const p2 = film.crossSourceSearch(kw, { onSource: o => followerCalls.push(o) })
    const [r1, r2] = await Promise.all([p1, p2])

    expect(asked).toBe(1)
    expect(originatorCalls).toHaveLength(1)
    expect(followerCalls).toHaveLength(0) // 红线：跟随者不得共享别人的回调
    expect(r1.map(h => h.video.id)).toEqual(['f1'])
    expect(r2.map(h => h.video.id)).toEqual(['f1'])
  })

  it('轮次结束后同关键词再来是新航班（再打一轮）', async () => {
    addSites([{ id: 's1' }])
    const kw = 'reflight'
    let asked = 0
    stubSearch('s1', async () => {
      asked++
      return { page: 1, pageCount: 1, total: 1, list: [kvod(kw, `f${asked}`)] }
    })

    const film = useFilm()
    await film.crossSourceSearch(kw)
    await film.crossSourceSearch(kw)
    expect(asked).toBe(2)
  })
})

describe('聚合总量与排序', () => {
  it('排序后截断 300 + onSummary 报 truncated；精确命中最前', async () => {
    // 300 是聚合总量上限：每源先截 60，需要 6 源 × 60 = 360 > 300
    addSites(['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map(id => ({ id })))
    const kw = 'trunc'
    for (const id of ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']) {
      stubSearch(id, async () => ({
        page: 1, pageCount: 1, total: 60,
        list: id === 'c1'
          ? [{ id: 'exact', name: kw, pic: '' }, ...Array.from({ length: 59 }, (_, i) => kvod(kw, `c1-${i}`))]
          : Array.from({ length: 60 }, (_, i) => kvod(kw, `${id}-${i}`)),
      }))
    }

    const film = useFilm()
    let summary: any = null
    const hits = await film.crossSourceSearch(kw, { onSummary: s => (summary = s) })
    expect(hits).toHaveLength(300)
    expect(summary?.truncated).toBe(true)
    expect(summary?.total).toBe(300)
    expect(hits[0]!.video.name).toBe(kw) // 精确命中排最前
  })

  it('onSummary.outcomes 覆盖全部源（终态汇总）', async () => {
    addSites([{ id: 'a' }, { id: 'b' }])
    const kw = 'summary-kw'
    stubSearch('a', async () => ({ page: 1, pageCount: 1, total: 1, list: [kvod(kw, 'a1')] }))
    stubSearch('b', async () => ({ page: 1, pageCount: 1, total: 0, list: [] }))

    const film = useFilm()
    let summary: any = null
    await film.crossSourceSearch(kw, { onSummary: s => (summary = s) })
    expect(summary.outcomes.map((o: any) => o.siteId).sort()).toEqual(['a', 'b'])
  })
})

describe('retrySourceSearch 单源重试', () => {
  it('只重搜指定源，过滤口径与主轮一致；站点不存在返回 null', async () => {
    addSites([{ id: 'r1' }])
    stubSearch('r1', async () => ({ page: 1, pageCount: 1, total: 1, list: [{ id: 'x1', name: '无关片', pic: '' }] }))

    const film = useFilm()
    const outcome = await film.retrySourceSearch('r1', '某个关键词')
    expect(outcome?.ok).toBe(true)
    expect(outcome?.list).toEqual([]) // 无关条目被滤（与主轮同口径）
    expect(await film.retrySourceSearch('不存在', 'kw')).toBeNull()
  })
})

describe('批次 E：搜索健康接线（recordHealth / siteFilter）', () => {
  it('recordHealth 只在轮次收尾交付全部 outcomes（含失败/超时源）', async () => {
    vi.useFakeTimers()
    addSites([{ id: 'oksrc' }, { id: 'deadsrc' }])
    const kw = 'health-outcomes'
    stubSearch('oksrc', async () => ({ page: 1, pageCount: 1, total: 1, list: [kvod(kw, 'o1')] }))
    stubSearch('deadsrc', async () => { throw new Error('boom') })

    const film = useFilm()
    const batches: any[][] = []
    await film.crossSourceSearch(kw, { recordHealth: o => batches.push(o) })
    expect(batches).toHaveLength(1)
    expect(batches[0].map(o => o.siteId).sort()).toEqual(['deadsrc', 'oksrc'])
    expect(batches[0].find(o => o.siteId === 'deadsrc')?.ok).toBe(false)
  })

  it('siteFilter 排除站点：不参与网络轮次，也不出现在 outcomes', async () => {
    addSites([{ id: 'keep' }, { id: 'drop' }])
    const kw = 'health-filter'
    let droppedAsked = 0
    stubSearch('keep', async () => ({ page: 1, pageCount: 1, total: 1, list: [kvod(kw, 'k1')] }))
    stubSearch('drop', async () => {
      droppedAsked++
      return { page: 1, pageCount: 1, total: 1, list: [kvod(kw, 'd1')] }
    })

    const film = useFilm()
    const batches: any[][] = []
    const hits = await film.crossSourceSearch(kw, {
      siteFilter: site => site.id !== 'drop',
      recordHealth: o => batches.push(o),
    })
    expect(hits.map(h => h.video.id)).toEqual(['k1'])
    expect(droppedAsked).toBe(0)
    expect(batches[0].map(o => o.siteId)).toEqual(['keep'])
  })
})
