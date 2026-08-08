import { describe, it, expect } from 'vitest'
import {
  mergeCollection,
  mergeStringArray,
  mergeMaps,
  mergeTombstones,
  filterCollectionTombstones,
  filterStringTombstones,
} from '../merge'

describe('mergeCollection', () => {
  it('并集去重：local + remote 不同 key 全保留', () => {
    const local = [{ id: 'a', v: 1 }, { id: 'b', v: 2 }]
    const remote = [{ id: 'c', v: 3 }, { id: 'd', v: 4 }]
    const merged = mergeCollection(local, remote, { key: x => x.id })
    expect(merged).toHaveLength(4)
    expect(merged.map(x => x.id).sort()).toEqual(['a', 'b', 'c', 'd'])
  })

  it('同 key 无 timestamp：保留 local', () => {
    const local = [{ id: 'a', v: 1 }]
    const remote = [{ id: 'a', v: 99 }]
    const merged = mergeCollection(local, remote, { key: x => x.id })
    expect(merged).toHaveLength(1)
    expect(merged[0].v).toBe(1)
  })

  it('同 key 有 timestamp：远程较新则取远程', () => {
    const local = [{ id: 'a', v: 1, ts: 100 }]
    const remote = [{ id: 'a', v: 99, ts: 200 }]
    const merged = mergeCollection(local, remote, {
      key: x => x.id,
      timestamp: x => x.ts,
    })
    expect(merged[0].v).toBe(99)
  })

  it('同 key 有 timestamp：本地较新则保留本地', () => {
    const local = [{ id: 'a', v: 1, ts: 300 }]
    const remote = [{ id: 'a', v: 99, ts: 200 }]
    const merged = mergeCollection(local, remote, {
      key: x => x.id,
      timestamp: x => x.ts,
    })
    expect(merged[0].v).toBe(1)
  })

  it('同 key + mergeMaps：标量取较新方，map 做并集', () => {
    interface Item {
      id: string
      name: string
      ts: number
      map: Record<string, number>
    }
    const local: Item = { id: 'a', name: 'old', ts: 100, map: { ep1: 10, ep2: 20 } }
    const remote: Item = { id: 'a', name: 'new', ts: 200, map: { ep2: 99, ep3: 30 } }

    const merged = mergeCollection([local], [remote], {
      key: x => x.id,
      timestamp: x => x.ts,
      mergeMaps: (base, mergee) => ({
        ...base,
        map: mergeMaps(base.map, mergee.map),
      }),
    })

    expect(merged[0].name).toBe('new') // 远程较新
    expect(merged[0].map).toEqual({ ep1: 10, ep2: 99, ep3: 30 }) // 并集，base 胜出
  })

  it('空数组安全处理', () => {
    expect(mergeCollection([], [], { key: (x: any) => x.id })).toEqual([])
    expect(mergeCollection([], [{ id: 'a' }], { key: (x: any) => x.id })).toHaveLength(1)
    expect(mergeCollection([{ id: 'a' }], [], { key: (x: any) => x.id })).toHaveLength(1)
  })
})

describe('mergeStringArray', () => {
  it('去重并保持 local 顺序优先', () => {
    expect(mergeStringArray(['a', 'b'], ['b', 'c'])).toEqual(['a', 'b', 'c'])
  })

  it('截断到 maxLen', () => {
    expect(mergeStringArray(['a', 'b', 'c'], ['d', 'e'], 3)).toHaveLength(3)
    expect(mergeStringArray(['a', 'b', 'c'], ['d', 'e'], 3)).toEqual(['a', 'b', 'c'])
  })

  it('空数组安全', () => {
    expect(mergeStringArray([], [])).toEqual([])
    expect(mergeStringArray([], ['a'])).toEqual(['a'])
  })
})

describe('mergeMaps', () => {
  it('shallow merge，base 覆盖 mergee', () => {
    expect(mergeMaps<string, number>({ a: 1, b: 2 }, { b: 99, c: 3 })).toEqual({ a: 1, b: 2, c: 3 })
  })

  it('空 map 安全', () => {
    expect(mergeMaps<string, number>({}, { a: 1 })).toEqual({ a: 1 })
    expect(mergeMaps<string, number>({ a: 1 }, {})).toEqual({ a: 1 })
  })
})

describe('tombstones', () => {
  it('mergeTombstones 同 key 取较新的删除时间', () => {
    expect(mergeTombstones({ a: 100 }, { a: 200, b: 50 })).toEqual({ a: 200, b: 50 })
  })

  it('filterCollectionTombstones 删除时间晚于 item 时间戳则移除', () => {
    const items = [
      { id: 'a', ts: 100 },
      { id: 'b', ts: 300 },
    ]
    const filtered = filterCollectionTombstones(
      items,
      { a: 200, b: 200 },
      x => x.id,
      x => x.ts,
    )
    expect(filtered.map(x => x.id)).toEqual(['b'])
  })

  it('filterCollectionTombstones 删除后重新添加（item 时间戳更新）则保留', () => {
    const items = [{ id: 'a', ts: 400 }]
    const filtered = filterCollectionTombstones(items, { a: 200 }, x => x.id, x => x.ts)
    expect(filtered).toHaveLength(1)
  })

  it('filterStringTombstones 按字符串上次出现时间过滤', () => {
    const seenAt = { old: 100, fresh: 300 }
    expect(filterStringTombstones(['old', 'fresh'], { old: 200, fresh: 200 }, seenAt))
      .toEqual(['fresh'])
  })
})
