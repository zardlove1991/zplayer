// TVBox 订阅 store 单测（S8：同 URL 幂等更新，对齐 Marco ConfigLibrary.remember）。
import { describe, expect, it, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useTvboxStore } from '../stores/tvbox'

describe('tvbox store · addSubscription 幂等', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('新 URL 正常添加', () => {
    const store = useTvboxStore()
    const sub = store.addSubscription({ name: 'qist', url: 'https://a.example/cfg.json' })
    expect(store.subscriptions).toHaveLength(1)
    expect(sub.name).toBe('qist')
    expect(sub.enabled).toBe(true)
    expect(sub.importSites).toBe(true)
  })

  it('重复 URL 原位更新并返回已有订阅（不新建）', () => {
    const store = useTvboxStore()
    const first = store.addSubscription({ name: 'qist', url: 'https://a.example/cfg.json' })
    const again = store.addSubscription({ name: 'qist 新名', url: 'https://a.example/cfg.json', importSites: false })
    expect(store.subscriptions).toHaveLength(1)
    // store 返回值经 reactive 包装，原始对象与 proxy 不同——用 id 判同一订阅
    expect(again.id).toBe(first.id)
    expect(first.name).toBe('qist 新名')
    expect(first.importSites).toBe(false)
    expect(first.enabled).toBe(true)
  })

  it('停用过的订阅重导入不清 enabled（停用意图保留）', () => {
    const store = useTvboxStore()
    const first = store.addSubscription({ name: 'qist', url: 'https://a.example/cfg.json' })
    store.updateSubscription(first.id, { enabled: false })
    const again = store.addSubscription({ name: 'qist', url: 'https://a.example/cfg.json' })
    expect(store.subscriptions).toHaveLength(1)
    expect(again.id).toBe(first.id)
    expect(first.enabled).toBe(false)
  })
})
