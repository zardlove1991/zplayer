/**
 * loadRanking 指定源（源管理手动切换）单元测试
 *
 * 覆盖：rankAdapterKey 指定源成功 / 抛错 / 无数据 / 不支持 getRankings 四种场景，
 * 指定源失败时回退自动竞速，全部失败返回空数组。
 * 用 vi.mock 替换 factory，避免触发真实书源 / Pinia 副作用。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { loadRanking } from '../useNovelRanking'
import type { INovelAdapter, RankEntry, RankOptions } from '../../adapters/types'

vi.mock('../../adapters/factory', () => ({
  getRankableNovelAdapters: vi.fn(),
  getSearchableNovelAdapters: vi.fn(() => []),
}))

import { getRankableNovelAdapters } from '../../adapters/factory'

// ─── helpers ────────────────────────────────────────────────

interface MkRankAdapterOptions {
  /** getRankings 抛错 */
  throwOnRank?: boolean
  /** getRankings 返回空数组 */
  empty?: boolean
  /** 不提供 getRankings 实现 */
  noGetRankings?: boolean
}

function mkEntry(key: string): RankEntry {
  return {
    id: `${key}-1`,
    title: `${key}书`,
    author: `${key}作者`,
    coverUrl: '',
    description: '',
    category: '',
    status: '',
    score: '',
    tags: [],
    sourceUrl: `http://${key}/`,
  }
}

function mkRankAdapter(key: string, options: MkRankAdapterOptions = {}): INovelAdapter {
  const { throwOnRank = false, empty = false, noGetRankings = false } = options
  return {
    key,
    name: key,
    capabilities: { search: false, detail: false, read: false, rank: true, category: false },
    getRankings: noGetRankings
      ? undefined
      : async (_opts: RankOptions) => {
          if (throwOnRank) throw new Error(`${key} 榜单挂了`)
          if (empty) return []
          return [mkEntry(key)]
        },
  } as unknown as INovelAdapter
}

function setRankAdapters(adapters: INovelAdapter[]) {
  vi.mocked(getRankableNovelAdapters).mockReturnValue(adapters)
}

// ─── tests ───────────────────────────────────────────────────

describe('loadRanking 指定源（rankAdapterKey）', () => {
  beforeEach(() => {
    vi.mocked(getRankableNovelAdapters).mockReset()
  })

  it('1. 指定源成功 → 只跑指定源，返回其条目', async () => {
    const a = mkRankAdapter('rankSourceA')
    const b = mkRankAdapter('rankSourceB')
    setRankAdapters([a, b])

    const res = await loadRanking('male', 'hot', { rankAdapterKey: 'rankSourceA', skipResolve: true })

    expect(res).toHaveLength(1)
    expect(res[0].id).toBe('rankSourceA-1')
  })

  it('2. 指定源抛错 → 回退自动竞速到下一个可用源', async () => {
    const a = mkRankAdapter('rankSourceA', { throwOnRank: true })
    const b = mkRankAdapter('rankSourceB')
    setRankAdapters([a, b])

    const res = await loadRanking('male', 'hot', { rankAdapterKey: 'rankSourceA', skipResolve: true })

    expect(res).toHaveLength(1)
    expect(res[0].id).toBe('rankSourceB-1')
  })

  it('3. 指定源无数据 → 回退自动竞速', async () => {
    const a = mkRankAdapter('rankSourceA', { empty: true })
    const b = mkRankAdapter('rankSourceB')
    setRankAdapters([a, b])

    const res = await loadRanking('male', 'hot', { rankAdapterKey: 'rankSourceA', skipResolve: true })

    expect(res).toHaveLength(1)
    expect(res[0].id).toBe('rankSourceB-1')
  })

  it('4. 指定源不支持 getRankings → 回退自动竞速', async () => {
    const a = mkRankAdapter('rankSourceA', { noGetRankings: true })
    const b = mkRankAdapter('rankSourceB')
    setRankAdapters([a, b])

    const res = await loadRanking('male', 'hot', { rankAdapterKey: 'rankSourceA', skipResolve: true })

    expect(res).toHaveLength(1)
    expect(res[0].id).toBe('rankSourceB-1')
  })

  it('5. 全部源失败 → 返回空数组（不 throw）', async () => {
    const a = mkRankAdapter('rankSourceA', { throwOnRank: true })
    const b = mkRankAdapter('rankSourceB', { throwOnRank: true })
    setRankAdapters([a, b])

    const res = await loadRanking('male', 'hot', { rankAdapterKey: 'rankSourceA', skipResolve: true })

    expect(res).toEqual([])
  })

  it('6. 未指定源 → 自动竞速取第一个可用源', async () => {
    const a = mkRankAdapter('rankSourceA')
    const b = mkRankAdapter('rankSourceB')
    setRankAdapters([a, b])

    const res = await loadRanking('male', 'hot', { skipResolve: true })

    expect(res).toHaveLength(1)
    expect(res[0].id).toBe('rankSourceA-1')
  })
})
