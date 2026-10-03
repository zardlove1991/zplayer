// importSites/importSources 的 preserveDisabled 选项（C15：tvbox 调用侧补丁下沉 store）。
// 语义：tvbox 重同步不得复活用户手动停用过的源；其余导入方（手动批量/聚合插件）
// 保持 incoming-wins 默认不变。
import { describe, expect, it, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { useSiteStore, type Site } from '../stores/site'
import { useIptvStore } from '../../live/stores/iptv'
import type { IptvSource } from '../../live/types'

function makeSite(id: string, overrides: Partial<Site> = {}): Site {
  return { id, name: `源 ${id}`, url: `https://example.com/${id}/api.php`, type: 't1', enabled: true, ...overrides }
}

function makeSource(id: string, overrides: Partial<IptvSource> = {}): IptvSource {
  return { id, name: `直播 ${id}`, url: `https://example.com/${id}.m3u`, enabled: true, ...overrides } as IptvSource
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('site.importSites preserveDisabled', () => {
  it('默认（无选项）incoming-wins：重导入复活停用源（既有语义不变）', () => {
    const store = useSiteStore()
    store.importSites([makeSite('a')])
    store.sites[0].enabled = false // 用户手动停用
    const r = store.importSites([makeSite('a')])
    expect(r.updated).toBe(1)
    expect(store.sites[0].enabled).toBe(true)
  })

  it('preserveDisabled：停用源保持停用，其余字段照常更新', () => {
    const store = useSiteStore()
    store.importSites([makeSite('a', { name: '旧名' })])
    store.sites[0].enabled = false
    const r = store.importSites([makeSite('a', { name: '新名', url: 'https://example.com/new/api.php' })], { preserveDisabled: true })
    expect(r.updated).toBe(1)
    expect(store.sites[0].enabled).toBe(false)
    expect(store.sites[0].name).toBe('新名')
  })

  it('preserveDisabled：停用源内容与传入一致时不虚报 updated（isSameSite 语义）', () => {
    const store = useSiteStore()
    const site = makeSite('a')
    store.importSites([site])
    store.sites[0].enabled = false
    const r = store.importSites([makeSite('a')], { preserveDisabled: true })
    expect(r.updated).toBe(0)
    expect(store.sites[0].enabled).toBe(false)
  })

  it('preserveDisabled：新源与启用中的既有源不受影响', () => {
    const store = useSiteStore()
    store.importSites([makeSite('live')])
    const r = store.importSites([makeSite('new'), makeSite('live')], { preserveDisabled: true })
    expect(r.added).toBe(1)
    expect(r.updated).toBe(0)
    expect(store.sites.find(s => s.id === 'live')?.enabled).toBe(true)
  })
})

describe('iptv.importSources preserveDisabled', () => {
  it('preserveDisabled：停用源保持停用，其余字段照常更新且保留旧 lastSyncAt', () => {
    const store = useIptvStore()
    store.importSources([makeSource('a', { lastSyncAt: 1000 })])
    store.sources[0].enabled = false
    const r = store.importSources([makeSource('a', { name: '改名', enabled: true })], { preserveDisabled: true })
    expect(r.updated).toBe(1)
    expect(store.sources[0].enabled).toBe(false)
    expect(store.sources[0].name).toBe('改名')
    expect(store.sources[0].lastSyncAt).toBe(1000)
  })

  it('默认（无选项）incoming-wins：复活停用源（既有语义不变）', () => {
    const store = useIptvStore()
    store.importSources([makeSource('a')])
    store.sources[0].enabled = false
    store.importSources([makeSource('a')])
    expect(store.sources[0].enabled).toBe(true)
  })
})
