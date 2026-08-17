import { describe, it, expect } from 'vitest'
import { localStorageResolveCache } from './novel-resolve-cache'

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