import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  createVersionedStorageLike,
  migratePersistedRaw,
  registerPersistSchema,
  getPersistSchema,
  resetPersistSchemaRegistryForTest,
  type StorageLike,
} from '../storage-schema'

function memoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    getItem: key => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => { map.set(key, value) },
    removeItem: key => { map.delete(key) },
  }
}

let warnSpy: ReturnType<typeof vi.spyOn>
let errorSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  resetPersistSchemaRegistryForTest()
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  warnSpy.mockRestore()
  errorSpy.mockRestore()
})

describe('未登记 store：逐字节直通（零行为变化）', () => {
  it('裸 payload 原样返回，无备份无写回', () => {
    const raw = '{"customRules":[],"anything":1}'
    const io = { backup: vi.fn(), writeBack: vi.fn() }
    expect(migratePersistedRaw('some-unregistered-store', raw, io)).toBe(raw)
    expect(io.backup).not.toHaveBeenCalled()
    expect(io.writeBack).not.toHaveBeenCalled()
  })

  it('损坏 JSON 也原样返回（未登记不救，保持插件原有吞异常行为）', () => {
    const io = { backup: vi.fn(), writeBack: vi.fn() }
    expect(migratePersistedRaw('some-unregistered-store', '{broken', io)).toBe('{broken')
  })

  it('包装器 roundtrip 字节相等', () => {
    const base = memoryStorage()
    const wrapped = createVersionedStorageLike(base)
    const raw = '{"a":"中文","n":123}'
    wrapped.setItem('k', raw)
    expect(base.map.get('k')).toBe(raw)
    expect(wrapped.getItem('k')).toBe(raw)
  })
})

describe('已登记 store：legacy v0 → 信封', () => {
  it('迁移 + 解包返回 + .bak-v0 备份 + 信封写回', () => {
    registerPersistSchema('store-a', { version: 1, migrations: { 0: d => ({ ...(d as object), flag: 1 }) } })
    const io = { backup: vi.fn(), writeBack: vi.fn() }
    const out = migratePersistedRaw('store-a', '{"a":1}', io)
    expect(JSON.parse(out as string)).toEqual({ a: 1, flag: 1 })
    expect(io.backup).toHaveBeenCalledWith('store-a.bak-v0', '{"a":1}')
    expect(io.writeBack).toHaveBeenCalledWith('store-a', JSON.stringify({ __v: 1, data: { a: 1, flag: 1 } }))
  })

  it('迁移幂等：legacy 首读迁移后，再读已写回的信封直接解包、无第二份备份', () => {
    registerPersistSchema('store-a', { version: 1, migrations: { 0: d => ({ ...(d as object), flag: 1 }) } })
    const base = memoryStorage()
    const wrapped = createVersionedStorageLike(base)
    // 首读：存量裸 payload，触发迁移 + 备份 + 信封写回
    base.map.set('store-a', '{"a":1}')
    expect(JSON.parse(wrapped.getItem('store-a') as string)).toEqual({ a: 1, flag: 1 })
    expect(base.map.get('store-a.bak-v0')).toBe('{"a":1}')
    // 二读：已是 v1 信封 → 同版本解包直出，数据不再变、不再备份
    const snapshot = new Map(base.map)
    expect(JSON.parse(wrapped.getItem('store-a') as string)).toEqual({ a: 1, flag: 1 })
    expect(new Map(base.map)).toEqual(snapshot)
  })
})

describe('迁移链与容错', () => {
  it('v0→v2 两级顺序执行', () => {
    registerPersistSchema('store-b', {
      version: 2,
      migrations: {
        0: d => ({ ...(d as object), v: 1 }),
        1: d => ({ ...(d as object), v: 2 }),
      },
    })
    const io = { backup: vi.fn(), writeBack: vi.fn() }
    const out = JSON.parse(migratePersistedRaw('store-b', '{"v":0}', io) as string)
    expect(out).toEqual({ v: 2 })
  })

  it('信封 v1 数据只跑第二级', () => {
    registerPersistSchema('store-b', {
      version: 2,
      migrations: {
        0: d => ({ ...(d as object), touched0: true }),
        1: d => ({ ...(d as object), touched1: true }),
      },
    })
    const io = { backup: vi.fn(), writeBack: vi.fn() }
    const raw = JSON.stringify({ __v: 1, data: { x: 1 } })
    const out = JSON.parse(migratePersistedRaw('store-b', raw, io) as string)
    expect(out).toEqual({ x: 1, touched1: true })
    expect(out.touched0).toBeUndefined()
    expect(io.backup).toHaveBeenCalledWith('store-b.bak-v1', raw)
  })

  it('单级抛错：保留该级原值继续', () => {
    registerPersistSchema('store-c', {
      version: 2,
      migrations: {
        0: () => { throw new Error('boom') },
        1: d => ({ ...(d as object), done: true }),
      },
    })
    const io = { backup: vi.fn(), writeBack: vi.fn() }
    const out = JSON.parse(migratePersistedRaw('store-c', '{"v":0}', io) as string)
    expect(out).toEqual({ v: 0, done: true })
    expect(warnSpy).toHaveBeenCalled()
  })

  it('缺失迁移函数：warn 跳过该级', () => {
    registerPersistSchema('store-d', { version: 2, migrations: { 1: d => ({ ...(d as object), done: true }) } })
    const io = { backup: vi.fn(), writeBack: vi.fn() }
    const out = JSON.parse(migratePersistedRaw('store-d', '{"v":0}', io) as string)
    expect(out).toEqual({ v: 0, done: true })
    expect(warnSpy).toHaveBeenCalled()
  })
})

describe('降级与损坏', () => {
  it('payload __v 高于代码版本：拒绝 hydrate + .bak-future-vN + console.error', () => {
    registerPersistSchema('store-e', { version: 1, migrations: {} })
    const io = { backup: vi.fn(), writeBack: vi.fn() }
    const raw = JSON.stringify({ __v: 5, data: { x: 1 } })
    expect(migratePersistedRaw('store-e', raw, io)).toBeNull()
    expect(io.backup).toHaveBeenCalledWith('store-e.bak-future-v5', raw)
    expect(io.writeBack).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalled()
  })

  it('已登记 key 的损坏 JSON：null + .bak-corrupt', () => {
    registerPersistSchema('store-f', { version: 1, migrations: {} })
    const io = { backup: vi.fn(), writeBack: vi.fn() }
    expect(migratePersistedRaw('store-f', '{broken', io)).toBeNull()
    expect(io.backup).toHaveBeenCalledWith('store-f.bak-corrupt', '{broken')
  })

  it('raw 为 null：直接返回 null，无任何副作用', () => {
    registerPersistSchema('store-g', { version: 1, migrations: {} })
    const io = { backup: vi.fn(), writeBack: vi.fn() }
    expect(migratePersistedRaw('store-g', null, io)).toBeNull()
    expect(io.backup).not.toHaveBeenCalled()
  })
})

describe('createVersionedStorageLike 接线', () => {
  it('已登记 key 的 setItem 包信封（字符串拼接，不二次 parse）', () => {
    registerPersistSchema('store-h', { version: 3, migrations: {} })
    const base = memoryStorage()
    const wrapped = createVersionedStorageLike(base)
    wrapped.setItem('store-h', '{"state":1}')
    expect(base.map.get('store-h')).toBe('{"__v":3,"data":{"state":1}}')
    // 读回：同版本解包直出
    expect(JSON.parse(wrapped.getItem('store-h') as string)).toEqual({ state: 1 })
  })

  it('备份/写回失败只 warn，不影响主流程', () => {
    registerPersistSchema('store-i', { version: 1, migrations: { 0: d => d } })
    const base = memoryStorage()
    // 先塞一段存量裸 payload
    base.map.set('store-i', '{"legacy":1}')
    const wrapped = createVersionedStorageLike(base)
    // 把 base.setItem 换成对 .bak 键抛错（模拟配额满的偶发场景）；迁移写回 key 本身不抛
    const origSet = base.setItem
    base.setItem = (key, value) => {
      if (key.includes('.bak-')) throw new Error('quota exceeded')
      origSet(key, value)
    }
    const out = wrapped.getItem('store-i')
    expect(JSON.parse(out as string)).toEqual({ legacy: 1 }) // 迁移读流程不受备份失败影响
    expect(warnSpy).toHaveBeenCalled()
  })

  it('备份同名覆盖不堆积：反复迁移同一 key，.bak-v0 始终只有一份且为最新原文', () => {
    registerPersistSchema('store-l', { version: 1, migrations: { 0: d => d } })
    const base = memoryStorage()
    const wrapped = createVersionedStorageLike(base)
    // 模拟 writeBack 一直失败的极端场景：每次读都重跑迁移、重写备份
    base.map.set('store-l', '{"gen":1}')
    wrapped.getItem('store-l')
    base.map.set('store-l', '{"gen":2}') // 绕过包装器直接换原文（模拟写回未生效后再读）
    wrapped.getItem('store-l')
    base.map.set('store-l', '{"gen":3}')
    wrapped.getItem('store-l')
    const bakKeys = [...base.map.keys()].filter(k => k.startsWith('store-l.bak-'))
    expect(bakKeys).toEqual(['store-l.bak-v0']) // 同名覆盖，不堆积
    expect(base.map.get('store-l.bak-v0')).toBe('{"gen":3}') // 是最后一次的原文
  })

  it('base.getItem 抛异常：返回 null（干净跳过 hydrate）', () => {
    const wrapped = createVersionedStorageLike({
      getItem: () => { throw new Error('storage unavailable') },
      setItem: () => {},
      removeItem: () => {},
    })
    expect(wrapped.getItem('anything')).toBeNull()
  })
})

describe('登记表', () => {
  it('register / get 往返', () => {
    const entry = { version: 1, migrations: {} }
    registerPersistSchema('store-j', entry)
    expect(getPersistSchema('store-j')).toBe(entry)
    expect(getPersistSchema('store-k')).toBeUndefined()
  })
})
