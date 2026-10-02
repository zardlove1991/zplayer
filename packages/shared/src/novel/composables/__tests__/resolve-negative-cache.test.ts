// 跨源解析负缓存防污染回归(2026-09 审计 2.2):
// 旧实现把「源查询失败」与「确实无命中」都折叠成空数组并写 7 天权威负缓存 ——
// 断网一次,该书 7 天内 resolveBookSources 永远 0 候选(AGENTS 8-29 AniSkip 教训重演)。
// 修复后:仅「全部源正常应答且无命中」才写空缓存;有源失败不落缓存。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { INovelAdapter, NovelSearchResult } from '../../adapters/types'
import type { ResolveCache } from '../../utils/novel-resolve-cache'

vi.mock('../../adapters/factory', () => ({
  getRankableNovelAdapters: vi.fn(() => []),
  getSearchableNovelAdapters: vi.fn(),
}))

vi.mock('../../adapters/match', () => ({
  normalizeNovelKey: vi.fn((s: string) => s.trim().toLowerCase()),
  novelMergeKey: vi.fn((t: string, a: string) => `${t}::${a}`),
  pickBestMatch: vi.fn((results: NovelSearchResult[]) => results[0] ?? null),
}))

import { getSearchableNovelAdapters } from '../../adapters/factory'
import { resetSourceGateForTests } from '../../utils/novel-source-gate'
import { resolveBookSources } from '../useNovelRanking'

function mkAdapter(key: string, behavior: 'hit' | 'miss' | 'error'): INovelAdapter {
  return {
    key,
    name: key,
    capabilities: { search: true, detail: false, read: false, rank: false, category: false },
    search: async () => {
      if (behavior === 'error') throw new Error(`${key} 网络挂了`)
      if (behavior === 'hit') {
        return [{
          site: key,
          bookId: 'b1',
          title: '测试书',
          author: '测试作者',
          coverUrl: '',
          description: '',
          latestChapter: '',
        }] as unknown as NovelSearchResult[]
      }
      return []
    },
  } as unknown as INovelAdapter
}

/** 内存版 ResolveCache,记录 set 调用 */
function mkCache() {
  const store = new Map<string, { result: NovelSearchResult[], cachedAt: number }>()
  const setCalls: string[] = []
  const cache: ResolveCache = {
    getEntry: key => store.get(key),
    set(key, value) {
      setCalls.push(key)
      store.set(key, { result: value, cachedAt: Date.now() })
    },
    clear: () => store.clear(),
  }
  return { cache, setCalls, store }
}

function setSearchAdapters(adapters: INovelAdapter[]) {
  vi.mocked(getSearchableNovelAdapters).mockReturnValue(adapters)
}

beforeEach(() => {
  vi.mocked(getSearchableNovelAdapters).mockReset()
  // 引擎 A 现在过共享 gate（超时/熔断/健康门控）：清掉上一用例留下的会话熔断，
  // 否则前序用例失败的源在本用例被静默跳过（负缓存断言本身未变）
  resetSourceGateForTests()
})

describe('resolveBookSources 负缓存防污染', () => {
  it('全部源网络失败 → 不写缓存,返回空数组(核心回归)', async () => {
    setSearchAdapters([mkAdapter('a', 'error'), mkAdapter('b', 'error'), mkAdapter('c', 'error')])
    const { cache, setCalls } = mkCache()
    const res = await resolveBookSources('测试书', '测试作者', cache)
    expect(res).toEqual([])
    expect(setCalls).toEqual([])
  })

  it('部分源失败且无命中 → 不写缓存(结果可能是假阴性)', async () => {
    setSearchAdapters([mkAdapter('a', 'miss'), mkAdapter('b', 'error')])
    const { cache, setCalls } = mkCache()
    const res = await resolveBookSources('测试书', '测试作者', cache)
    expect(res).toEqual([])
    expect(setCalls).toEqual([])
  })

  it('全部源正常应答且无命中 → 写权威空缓存', async () => {
    setSearchAdapters([mkAdapter('a', 'miss'), mkAdapter('b', 'miss')])
    const { cache, setCalls } = mkCache()
    const res = await resolveBookSources('测试书', '测试作者', cache)
    expect(res).toEqual([])
    expect(setCalls).toEqual(['测试书::测试作者'])
  })

  it('部分源失败但有命中 → 返回命中但不写缓存（瘦结果不冻结 7 天）', async () => {
    setSearchAdapters([mkAdapter('a', 'hit'), mkAdapter('b', 'error')])
    const { cache, setCalls } = mkCache()
    const res = await resolveBookSources('测试书', '测试作者', cache)
    expect(res).toHaveLength(1)
    expect(setCalls).toEqual([])
  })

  it('有命中 → 正常写缓存', async () => {
    setSearchAdapters([mkAdapter('a', 'hit'), mkAdapter('b', 'miss')])
    const { cache, setCalls, store } = mkCache()
    const res = await resolveBookSources('测试书', '测试作者', cache)
    expect(res).toHaveLength(1)
    expect(setCalls).toEqual(['测试书::测试作者'])
    expect(store.get('测试书::测试作者')?.result).toHaveLength(1)
  })

  it('失败未缓存后重查:网络恢复 → 命中并写缓存(断网不会污染 7 天)', async () => {
    const adapters = [mkAdapter('a', 'error')]
    setSearchAdapters(adapters)
    const { cache, setCalls } = mkCache()
    expect(await resolveBookSources('测试书', '测试作者', cache)).toEqual([])
    expect(setCalls).toEqual([])

    // 网络恢复（重置会话熔断：上一轮失败已把源 'a' 熔断 10 分钟——gate 引入的会话态）
    resetSourceGateForTests()
    setSearchAdapters([mkAdapter('a', 'hit')])
    const res = await resolveBookSources('测试书', '测试作者', cache)
    expect(res).toHaveLength(1)
    expect(setCalls).toEqual(['测试书::测试作者'])
  })
})
