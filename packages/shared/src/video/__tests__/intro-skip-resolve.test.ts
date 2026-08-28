import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

const mocks = vi.hoisted(() => ({
  http: vi.fn(),
  proxyUrl: vi.fn((u: string) => u),
}))

vi.mock('../../core', () => ({
  http: mocks.http,
  proxyUrl: mocks.proxyUrl,
}))

vi.mock('../tmdb', () => ({
  isTmdbApiKey: vi.fn(() => false),
  tmdbSearch: vi.fn(async () => null),
}))

import { edgeTargetId, resolveSeasonMalId, resolveMalIdForTitle, type AnilistMediaNode } from '../intro-skip/resolve'
import { useSettingStore } from '../stores/setting'

function media(id: number, idMal: number | null, edges: Array<{ relationType: string; node: { id: number; format: string } }> = []): AnilistMediaNode {
  return { id, idMal, format: 'TV', relations: { edges } }
}

/** mock http：按调用序返回 GraphQL body 列表。 */
function mockSequence(bodies: Array<AnilistMediaNode | null>) {
  bodies.forEach((m) => {
    mocks.http.mockImplementationOnce(async () => ({
      statusCode: 200,
      data: { data: m ? { Media: m } : {} },
    }))
  })
}

describe('edgeTargetId 纯函数', () => {
  it('取第一条 TV PREQUEL 边，跳过 OVA', () => {
    const m = media(1, null, [
      { relationType: 'PREQUEL', node: { id: 9, format: 'OVA' } },
      { relationType: 'PREQUEL', node: { id: 2, format: 'TV' } },
      { relationType: 'SEQUEL', node: { id: 3, format: 'TV' } },
    ])
    expect(edgeTargetId(m, 'PREQUEL')).toBe(2)
    expect(edgeTargetId(m, 'SEQUEL')).toBe(3)
  })

  it('无边返回 null', () => {
    expect(edgeTargetId(media(1, null), 'SEQUEL')).toBeNull()
  })
})

describe('resolveSeasonMalId 季对齐走链', () => {
  beforeEach(() => {
    mocks.http.mockReset()
    mocks.proxyUrl.mockImplementation((u: string) => u)
  })

  it('targetSeason=1 直接返回命中条目 idMal', async () => {
    mockSequence([media(10, 111, [])])
    await expect(resolveSeasonMalId('進撃の巨人', 1)).resolves.toBe(111)
  })

  it('S1 命中 + SEQUEL 前进 1 步（第二季）', async () => {
    mockSequence([
      media(10, 111, [{ relationType: 'SEQUEL', node: { id: 11, format: 'TV' } }]),
      media(11, 222, []),
    ])
    await expect(resolveSeasonMalId('進撃の巨人', 2)).resolves.toBe(222)
  })

  it('独立标题续作直接命中第 2 季：PREQUEL 回溯到链头再前进', async () => {
    mockSequence([
      media(11, 222, [{ relationType: 'PREQUEL', node: { id: 10, format: 'TV' } }]), // 搜索命中 S2
      media(10, 111, [{ relationType: 'SEQUEL', node: { id: 11, format: 'TV' } }]), // 回溯到 S1
      media(11, 222, []), // 前进回 S2
    ])
    await expect(resolveSeasonMalId('呪術廻戦 懐玉・玉折', 2)).resolves.toBe(222)
  })

  it('SEQUEL 走不到目标季 → null', async () => {
    mockSequence([media(10, 111, [])])
    await expect(resolveSeasonMalId('某番', 3)).resolves.toBeNull()
  })

  it('搜索无结果 → null', async () => {
    mockSequence([null])
    await expect(resolveSeasonMalId('不存在的番', 1)).resolves.toBeNull()
  })
})

describe('resolveMalIdForTitle 协调层', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mocks.http.mockReset()
    mocks.proxyUrl.mockImplementation((u: string) => u)
  })

  it('无 TMDB key：直接用片名走 AniList', async () => {
    useSettingStore().tmdbApiKey = ''
    mockSequence([media(10, 111, [])])
    await expect(resolveMalIdForTitle({ name: '咒术回战' }, 1)).resolves.toBe(111)
    // 第一跳是 AniList POST，无 TMDB 请求
    expect(mocks.http).toHaveBeenCalledTimes(1)
  })
})
