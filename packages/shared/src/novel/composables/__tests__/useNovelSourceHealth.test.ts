/**
 * useNovelSourceHealth 单元测试。
 *
 * 覆盖两个防重复请求行为：
 *   - connect 失败时跳过 search，不再对不可达源重复发 /search.php
 *   - checkAllInBackground 只补缺失/过期记录，新鲜结果不重复打
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('../../adapters/factory', () => ({
  getAllNovelAdapters: vi.fn(),
}))
vi.mock('../../adapters/utils', () => ({
  fetchText: vi.fn(),
}))

import { getAllNovelAdapters } from '../../adapters/factory'
import { fetchText } from '../../adapters/utils'
import { useNovelSourceHealthStore } from '../../stores/novel-source-health'
import { useNovelSourceHealth } from '../useNovelSourceHealth'
import type { INovelAdapter } from '../../adapters/types'

function mkAdapter(key: string, overrides: Partial<INovelAdapter> = {}): INovelAdapter {
  return {
    key,
    name: key,
    origin: `https://${key}.test`,
    capabilities: { search: true, detail: true, read: true, rank: false, category: false },
    search: vi.fn(async () => []),
    ...overrides,
  } as INovelAdapter
}

describe('useNovelSourceHealth', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
  })

  it('connect 失败时跳过 search，不再对不可达源发搜索请求', async () => {
    const adapter = mkAdapter('dead', {
      search: vi.fn(async () => []),
    })
    vi.mocked(fetchText).mockRejectedValueOnce(new Error('TLS handshake failed'))

    const result = await useNovelSourceHealth().runCheck(adapter)

    expect(result.capabilities?.connect).toBe('fail')
    expect(result.capabilities?.search).toBe('fail')
    expect(result.error).toContain('跳过（连通失败）')
    expect(adapter.search).not.toHaveBeenCalled()
  })

  it('checkAllInBackground 有新鲜结果时跳过，不重复请求', async () => {
    const adapter = mkAdapter('alive')
    vi.mocked(getAllNovelAdapters).mockReturnValue([adapter])
    const store = useNovelSourceHealthStore()
    store.setResult({
      siteId: 'alive',
      siteName: 'alive',
      status: 'healthy',
      checkedAt: Date.now(),
      capabilities: { connect: 'ok', search: 'ok' },
    })

    await useNovelSourceHealth().checkAllInBackground()

    expect(fetchText).not.toHaveBeenCalled()
    expect(adapter.search).not.toHaveBeenCalled()
  })

  it('checkAllInBackground 缺失记录时补齐，并把结果写入 store', async () => {
    const adapter = mkAdapter('new-source')
    vi.mocked(getAllNovelAdapters).mockReturnValue([adapter])
    vi.mocked(fetchText).mockResolvedValue('<html>ok</html>')
    const store = useNovelSourceHealthStore()

    await useNovelSourceHealth().checkAllInBackground()

    expect(fetchText).toHaveBeenCalledTimes(1)
    expect(adapter.search).toHaveBeenCalledTimes(1)
    expect(store.results['new-source']?.status).toBe('healthy')
    expect(store.results['new-source']?.searchResultCount).toBe(0)
  })
})
