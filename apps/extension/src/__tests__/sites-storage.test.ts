// sites.ts 存储缝直接测试：内存实现注入后，两层读写/合并口径不再依赖 globalThis.chrome 桩。
import { afterEach, describe, expect, it } from 'vitest'
import type { Site } from '@zplayer/shared/video'
import {
  loadDesktopSyncedAt,
  loadDesktopSites,
  loadLocalSites,
  loadSites,
  saveDesktopSites,
  saveSites,
  setSitesStorage,
} from '../shared/sites'

function memoryStorage(initial: Record<string, unknown> = {}) {
  const store = new Map(Object.entries(initial))
  return {
    impl: {
      get: async (keys: string | string[]) => Object.fromEntries(
        (Array.isArray(keys) ? keys : [keys]).map(k => [k, store.get(k)]),
      ),
      set: async (obj: Record<string, unknown>) => { for (const [k, v] of Object.entries(obj)) store.set(k, v) },
    },
    store,
  }
}

const site = (id: string, url = `https://${id}.example.com/api`): Site => ({ id, name: id, url, type: 't1', enabled: true })

describe('sites 存储缝（StorageLike 注入）', () => {
  afterEach(() => { setSitesStorage(null) })

  it('两层各自读写互不穿透；loadSites 合并本地优先', async () => {
    const { impl } = memoryStorage()
    setSitesStorage(impl)
    await saveSites([site('local1')])
    await saveDesktopSites([site('desk1'), site('local1', 'https://different.example.com/api')], 12345)
    expect(await loadLocalSites()).toHaveLength(1)
    expect(await loadDesktopSites()).toHaveLength(2)
    const merged = await loadSites()
    expect(merged.map(s => s.id)).toEqual(['local1', 'desk1'])
    expect(await loadDesktopSyncedAt()).toBe(12345)
  })

  it('同步整层替换：桌面层减少时 loadSites 同步消失（桌面删除可传播）', async () => {
    const { impl } = memoryStorage()
    setSitesStorage(impl)
    await saveDesktopSites([site('d1'), site('d2')], 1)
    await saveDesktopSites([site('d1')], 2)
    expect((await loadDesktopSites()).map(s => s.id)).toEqual(['d1'])
    expect((await loadSites()).map(s => s.id)).toEqual(['d1'])
  })

  it('畸形存储条目（id 非字符串）被 coerce 剔除', async () => {
    const { impl, store } = memoryStorage()
    setSitesStorage(impl)
    store.set('zplayer:sites', [{ id: 'ok' }, { nope: true }, null])
    expect((await loadLocalSites()).map(s => s.id)).toEqual(['ok'])
  })
})
