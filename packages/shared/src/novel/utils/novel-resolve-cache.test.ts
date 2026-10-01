import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { localStorageResolveCache, RESOLVE_CACHE_STORAGE_KEY } from './novel-resolve-cache'
import { setPlatformStorage, type PlatformStorage } from '../../core'

function memoryBacking(): PlatformStorage & { backing: Map<string, any> } {
  const backing = new Map<string, any>()
  return {
    backing,
    getSync: <T = any>(key: string): T | null => (backing.has(key) ? (backing.get(key) as T) : null),
    setSync: (key: string, value: any) => { backing.set(key, value) },
    removeSync: (key: string) => { backing.delete(key) },
  }
}

describe('localStorageResolveCache', () => {
  it('set 后 getEntry round-trip 保留 cachedAt', () => {
    const c = localStorageResolveCache()
    const r = [{ site: 'sourceB', bookId: 'b1', title: 'T', author: 'A' }]
    c.set('k', r)
    const entry = c.getEntry('k')
    expect(entry?.result).toEqual(r)
    expect(typeof entry?.cachedAt).toBe('number')
    c.clear()
  })

  it('损坏 JSON 返回空 map（不抛）', () => {
    // 直接往 localStorage 写坏数据（node 环境用内存兜底，模拟损坏需注入）
    const c = localStorageResolveCache()
    // 无 localStorage 时是内存 map，无法从外部写坏；这里只验证 getEntry 对缺失 key 返回 undefined 不抛
    expect(c.getEntry('nonexistent')).toBeUndefined()
  })

  it('无 localStorage 时不抛（内存兜底）', () => {
    const c = localStorageResolveCache()
    c.set('a', [])
    expect(c.getEntry('a')).toBeDefined()
    c.clear()
    expect(c.getEntry('a')).toBeUndefined()
  })
})

// 注入用例放最后且用 beforeAll/afterAll 恢复空注入：vitest 按文件隔离模块，
// 但本文件内前 3 个用例依赖「未注入走内存兜底」，注入态不能提前生效。
describe('localStorageResolveCache（注入 PlatformStorage 后）', () => {
  beforeAll(() => {
    setPlatformStorage(memoryBacking())
  })

  it('去抖写回后，新实例（模拟重启）能从持久层读到；写盘的是对象，序列化归端管', () => {
    vi.useFakeTimers()
    try {
      const impl = memoryBacking()
      setPlatformStorage(impl)
      const a = localStorageResolveCache()
      a.set('k', [{ site: 'sourceB', bookId: 'b1', title: 'T', author: 'A' }])
      vi.advanceTimersByTime(1100) // PERSIST_DEBOUNCE_MS = 1000
      expect(impl.backing.get(RESOLVE_CACHE_STORAGE_KEY)).toEqual({
        k: { result: [{ site: 'sourceB', bookId: 'b1', title: 'T', author: 'A' }], cachedAt: expect.any(Number) },
      })
      const b = localStorageResolveCache()
      expect(b.getEntry('k')?.result).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('存量裸 JSON 字符串兼容：uni 对无 envelope 的旧数据原样返回 string', () => {
    const impl = memoryBacking()
    impl.backing.set(
      RESOLVE_CACHE_STORAGE_KEY,
      JSON.stringify({ old: { result: [{ site: 's', bookId: 'b', title: 'T', author: 'A' }], cachedAt: 1 } }),
    )
    setPlatformStorage(impl)
    const c = localStorageResolveCache()
    expect(c.getEntry('old')?.cachedAt).toBe(1)
  })

  it('损坏 JSON（string 形态）不抛，当空缓存', () => {
    const impl = memoryBacking()
    impl.backing.set(RESOLVE_CACHE_STORAGE_KEY, '{broken json')
    setPlatformStorage(impl)
    const c = localStorageResolveCache()
    expect(c.getEntry('nonexistent')).toBeUndefined()
    c.set('fresh', [])
    expect(c.getEntry('fresh')).toBeDefined()
  })

  afterAll(() => {
    setPlatformStorage(memoryBacking()) // 还原为可注入空实现，避免半闭合状态
  })
})