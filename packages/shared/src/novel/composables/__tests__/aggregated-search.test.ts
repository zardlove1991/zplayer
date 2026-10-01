/**
 * aggregatedSearch 渐进上屏（onSourceDone）+ probeAuthorWorks 会话 memo 的单元测试。
 *
 * factory 用 vi.mock + importOriginal 打补丁（只换 getAllNovelAdapters），
 * 避免真实 factory 拉起规则源注册的 Pinia 副作用；源 settle 用手动 deferred 保证确定性。
 */
import { describe, it, expect, vi } from 'vitest'
import {
  aggregatedSearch,
  probeAuthorWorks,
  probeBookSources,
  sanitizeLatestChapterText,
  stripTitleCategoryTags,
} from '../useNovel'
import type { INovelAdapter, NovelSearchResult } from '../../adapters/types'

const state = vi.hoisted(() => ({ adapters: [] as INovelAdapter[] }))

vi.mock('../../adapters/factory', async importOriginal => ({
  ...(await importOriginal<typeof import('../../adapters/factory')>()),
  getAllNovelAdapters: () => state.adapters,
}))

function mkAdapter(key: string, search: INovelAdapter['search']): INovelAdapter {
  return {
    key,
    name: key,
    capabilities: { search: true, detail: false, read: false, rank: false, category: false },
    search,
  } as INovelAdapter
}

function mkBook(site: string, title: string, author = '天蚕土豆'): NovelSearchResult {
  return { site, bookId: `${site}-1`, title, author, url: `http://${site}/1` }
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

/** 等 N 轮微任务，让已 resolve 的 adapter.search 走完 merge + emit */
async function flush(times = 5) {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

describe('aggregatedSearch 渐进上屏', () => {
  it('快源先落定先出快照，慢源落定后补充；最终结果与最后一次快照一致', async () => {
    const slow = deferred<NovelSearchResult[]>()
    state.adapters = [
      mkAdapter('fast', async () => [mkBook('fast', '斗破苍穹')]),
      mkAdapter('slow', () => slow.promise),
    ]

    const snapshots: Array<{ results: unknown[], warnings: Record<string, string> }> = []
    const finalPromise = aggregatedSearch('天蚕土豆', {
      onSourceDone: (snapshot) => { snapshots.push(snapshot) },
    })

    await flush()
    expect(snapshots.length).toBe(1)
    expect(snapshots[0]!.results.length).toBe(1)
    expect(snapshots[0]!.results[0]).toMatchObject({ title: '斗破苍穹', preferredSite: 'fast' })

    slow.resolve([mkBook('slow', '斗破苍穹'), mkBook('slow', '武动乾坤')])
    const final = await finalPromise

    expect(final.results.length).toBe(2)
    expect(snapshots.length).toBe(2)
    expect(snapshots[1]!.results.length).toBe(2)
    // 斗破苍穹两源命中，sourceCount=2 排前
    expect(final.results[0]).toMatchObject({ title: '斗破苍穹', sourceCount: 2 })
    expect(final.warnings).toEqual({})
  })

  it('单源失败记入 warnings 快照，不阻塞其他源', async () => {
    state.adapters = [
      mkAdapter('dead', async () => { throw new Error('DNS 挂了') }),
      mkAdapter('alive', async () => [mkBook('alive', '元尊')]),
    ]

    const snapshots: Array<{ results: unknown[], warnings: Record<string, string> }> = []
    const final = await aggregatedSearch('天蚕土豆', {
      onSourceDone: (snapshot) => { snapshots.push(snapshot) },
    })

    expect(final.results.length).toBe(1)
    expect(final.warnings).toEqual({ dead: 'DNS 挂了' })
    expect(snapshots[snapshots.length - 1]!.warnings).toEqual({ dead: 'DNS 挂了' })
  })

  it('不传 options 时行为不变（一次性返回全量结果）', async () => {
    state.adapters = [
      mkAdapter('a', async () => [mkBook('a', '大主宰')]),
      mkAdapter('b', async () => [mkBook('b', '大主宰')]),
    ]
    const final = await aggregatedSearch('天蚕土豆')
    expect(final.results.length).toBe(1)
    expect(final.results[0]).toMatchObject({ title: '大主宰', sourceCount: 2 })
  })
})

describe('合并层清洗（源站数据质量）', () => {
  it('stripTitleCategoryTags 剥方/圆括号分类前缀，可连续多段', () => {
    expect(stripTitleCategoryTags('[玄幻]斗罗大陆')).toBe('斗罗大陆')
    expect(stripTitleCategoryTags('【玄幻】斗罗大陆')).toBe('斗罗大陆')
    expect(stripTitleCategoryTags('[玄幻][都市]书名')).toBe('书名')
    expect(stripTitleCategoryTags('斗罗大陆')).toBe('斗罗大陆')
    expect(stripTitleCategoryTags('[玄幻]')).toBe('[玄幻]') // 全剥光回退原标题
    expect(stripTitleCategoryTags('')).toBe('')
  })

  it('stripTitleCategoryTags 不误伤：CJK 直角引号与串中括号原样保留', () => {
    expect(stripTitleCategoryTags('「斗罗大陆」')).toBe('「斗罗大陆」')
    expect(stripTitleCategoryTags('『书名』')).toBe('『书名』')
    expect(stripTitleCategoryTags('斗罗[典藏]大陆')).toBe('斗罗[典藏]大陆')
    expect(stripTitleCategoryTags('[玄幻]斗罗[典藏]大陆')).toBe('斗罗[典藏]大陆') // 只剥前缀
  })

  it('sanitizeLatestChapterText 剥源站 HTML 属性垃圾', () => {
    expect(sanitizeLatestChapterText('target= _blank尾声')).toBe('尾声')
    expect(sanitizeLatestChapterText('target="_blank"尾声')).toBe('尾声')
    expect(sanitizeLatestChapterText('target= _blank 第一百八十四章 大结局 ')).toBe('第一百八十四章 大结局')
    expect(sanitizeLatestChapterText('正常章节名')).toBe('正常章节名')
    expect(sanitizeLatestChapterText('')).toBe('')
  })

  it('合并时同书不同分类前缀聚成一组，展示用干净标题', async () => {
    state.adapters = [
      mkAdapter('a', async () => [mkBook('a', '[玄幻]神澜奇域无双珠')]),
      mkAdapter('b', async () => [mkBook('b', '【玄幻】神澜奇域无双珠')]),
      mkAdapter('c', async () => [{ ...mkBook('c', '神澜奇域无双珠'), latestChapter: 'target= _blank第一章' }]),
    ]
    const final = await aggregatedSearch('唐家三少')
    expect(final.results.length).toBe(1)
    expect(final.results[0]).toMatchObject({ title: '神澜奇域无双珠', sourceCount: 3 })
    expect(final.results[0]!.latestChapter).toBe('第一章')
  })

  it('probeBookSources 匹配两侧剥前缀：书架/榜单原始带前缀标题也能找到合并组（P1 回归锁定）', async () => {
    state.adapters = [
      mkAdapter('a', async () => [mkBook('a', '[玄幻]神澜奇域无双珠')]),
      mkAdapter('b', async () => [mkBook('b', '神澜奇域无双珠')]),
    ]
    // 调用方传原始标题（带前缀），聚合结果合并标题已剥 —— 两侧剥前缀后必须命中
    const sources = await probeBookSources('[玄幻]神澜奇域无双珠', '唐家三少')
    expect(sources.length).toBe(2)
  })
})

describe('会话级源熔断（不依赖健康检测的自动止血）', () => {
  it('请求层失败一次即熔断 10 分钟：第二轮不发请求、不进 warnings；成功源不受影响', async () => {
    let flakyCalls = 0
    state.adapters = [
      mkAdapter('flaky404', async () => { flakyCalls++; throw new Error('HTTP 404') }),
      mkAdapter('alive2', async () => [mkBook('alive2', '琴帝')]),
    ]
    const first = await aggregatedSearch('琴帝')
    expect(first.warnings.flaky404).toBe('HTTP 404') // 第一轮：失败可见
    const second = await aggregatedSearch('琴帝')
    expect(flakyCalls).toBe(1) // 第二轮熔断生效，不再打
    expect(second.warnings).toEqual({}) // 熔断中的源静默跳过，不刷警告
    expect(second.results.length).toBe(1)
  })

  it('熔断冷却（10min）过后源自动恢复请求；成功会复位熔断状态', async () => {
    const { createPinia, setActivePinia } = await import('pinia')
    setActivePinia(createPinia()) // 隔离用例：避免前序用例的 Pinia 状态干扰（本用例不依赖）
    vi.useFakeTimers()
    vi.setSystemTime(0)
    try {
      let calls = 0
      state.adapters = [
        mkAdapter('flakyTimer', async () => { calls++; throw new Error('HTTP 502') }),
      ]
      await aggregatedSearch('琴帝')
      await aggregatedSearch('琴帝')
      expect(calls).toBe(1) // 熔断中
      vi.setSystemTime(11 * 60 * 1000) // 冷却已过
      await aggregatedSearch('琴帝')
      expect(calls).toBe(2) // 自动恢复
    }
    finally {
      vi.useRealTimers()
    }
  })
})

describe('probeAuthorWorks', () => {
  it('同名复用同一 probe（hover 预热与进页共享）；晚订阅者立即收到最新快照', async () => {
    const slow = deferred<NovelSearchResult[]>()
    state.adapters = [
      mkAdapter('fast', async () => [mkBook('fast', '斗破苍穹')]),
      mkAdapter('slow', () => slow.promise),
    ]

    const probe = probeAuthorWorks('天蚕土豆')
    const pushes: number[] = []
    probe.subscribe(s => pushes.push(s.results.length))

    await flush()
    expect(pushes).toEqual([1]) // 快源快照已推

    slow.resolve([mkBook('slow', '斗破苍穹')])
    const final = await probe.promise
    expect(final.results.length).toBe(1)
    expect(pushes).toEqual([1, 1]) // 慢源落定再推一次

    // 同名再次进入（memo 命中）→ 同一 probe；晚订阅立即拿到定格快照，完成后不再追加推送
    const again = probeAuthorWorks('天蚕土豆')
    expect(again).toBe(probe)
    const late: number[] = []
    again.subscribe(s => late.push(s.results.length))
    expect(late).toEqual([1])
    await flush()
    expect(late).toEqual([1])
  })

  it('不同作者各自建 probe；空名直接返回空结果', async () => {
    state.adapters = []
    const a = probeAuthorWorks('唐家三少')
    const b = probeAuthorWorks('辰东')
    expect(a).not.toBe(b)

    const blank = probeAuthorWorks('   ')
    expect(await blank.promise).toEqual({ results: [], warnings: {} })
    expect((await a.promise).results).toEqual([])
  })

  it('memo 超过 20 条按 FIFO 淘汰最旧作者', async () => {
    state.adapters = []
    const first = probeAuthorWorks('作者0')
    for (let i = 1; i <= 20; i++) probeAuthorWorks(`作者${i}`) // 20 个新作者挤掉最早的 作者0
    const reCreated = probeAuthorWorks('作者0')
    expect(reCreated).not.toBe(first)
  })
})

describe('健康门控（源管理检测判死的源不发明请求）', () => {
  it('connect=fail 或 search=fail 且未过期的源跳过；健康数据缺失/无 Pinia 时行为不变', async () => {
    const { createPinia, setActivePinia } = await import('pinia')
    const { useNovelSourceHealthStore } = await import('../../stores/novel-source-health')
    setActivePinia(createPinia())
    const health = useNovelSourceHealthStore()
    health.setResult({
      siteId: 'dead22',
      checkedAt: Date.now(),
      capabilities: { connect: 'fail', search: 'fail' },
      errors: ['connect: 域名停泊'],
    } as any)
    // wxsy 型：站点活着（connect ok）但搜索被反爬拒（403）——同样门控
    health.setResult({
      siteId: 'limited',
      checkedAt: Date.now(),
      capabilities: { connect: 'ok', search: 'fail' },
      errors: ['search: 403'],
    } as any)

    let deadCalled = false
    let limitedCalled = false
    state.adapters = [
      mkAdapter('dead22', async () => { deadCalled = true; return [] }),
      mkAdapter('limited', async () => { limitedCalled = true; return [] }),
      mkAdapter('alive', async () => [mkBook('alive', '琴帝')]),
    ]
    const final = await aggregatedSearch('琴帝')
    expect(deadCalled).toBe(false)
    expect(limitedCalled).toBe(false)
    expect(final.results.length).toBe(1)
    expect(final.warnings).toEqual({}) // 被门控的源不算「失败源」，不出警告条

    // 过期（>1h）的检测结果不门控，恢复原行为
    health.setResult({
      siteId: 'dead22',
      checkedAt: Date.now() - 2 * 60 * 60 * 1000,
      capabilities: { connect: 'fail' },
    } as any)
    const after = await aggregatedSearch('琴帝')
    expect(after.warnings).toEqual({})
    expect(after.results.length).toBe(1) // dead22 发了请求返回空（不抛错），alive 正常合并
  })
})
