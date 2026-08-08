import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { useSync } from '../useSync'
import type { SyncTransport } from '../transport'
import { useHistoryStore, type HistoryItem } from '../../video/stores/history'
import { useSettingStore } from '../../video/stores/setting'
import { useSiteStore } from '../../video/stores/site'

const CONFIG = {
  url: 'https://webdav.example.com/dav',
  remotePath: '/zplayer-sync',
  username: 'user',
  password: 'pass',
}

class MemoryTransport implements SyncTransport {
  remote: string | null = null

  async testConnection(): Promise<boolean> {
    return true
  }

  async ensureDir(): Promise<void> {}

  async upload(_config: any, _filename: string, content: string): Promise<void> {
    this.remote = content
  }

  async download(_config: any, _filename: string): Promise<string | null> {
    return this.remote
  }
}

function makeHistory(id: string, updatedAt: number): HistoryItem {
  return {
    id,
    name: `视频 ${id}`,
    siteId: 'site-a',
    playFlag: 'flag-a',
    episodeIndex: 0,
    episodeName: '第 1 集',
    playUrls: ['https://example.com/v.m3u8'],
    progress: 10,
    duration: 100,
    updatedAt,
  }
}

describe('sync flow：视频历史删除跨端传播', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('A 端删除历史后，B 端同步不再被远程旧记录复活', async () => {
    const transport = new MemoryTransport()

    // A 端：写入一条历史并上传
    setActivePinia(createPinia())
    const syncA = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    useHistoryStore().upsert(makeHistory('v1', 1000))
    await syncA.sync()

    // B 端：拉取，本地出现同一条历史
    setActivePinia(createPinia())
    const syncB = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    await syncB.sync()
    expect(useHistoryStore().history).toHaveLength(1)

    // A 端：删除该历史并再次同步
    setActivePinia(createPinia())
    const syncA2 = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    useHistoryStore().upsert(makeHistory('v1', 1000))
    await syncA2.sync()
    useHistoryStore().removeHistory('v1', 'site-a')
    await syncA2.sync()

    // 远程快照里应带墓碑且 stores 里没有该记录
    const remote = JSON.parse(transport.remote!)
    expect(remote.stores.history.history).toHaveLength(0)
    expect(Object.keys(remote.deleted.history)).toContain('v1:site-a:flag-a')

    // B 端：再次同步后，本地旧记录被墓碑过滤掉
    setActivePinia(createPinia())
    const syncB2 = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    useHistoryStore().upsert(makeHistory('v1', 1000))
    await syncB2.sync()
    expect(useHistoryStore().history).toHaveLength(0)
  })
})

describe('sync flow：forcePull 站点恢复', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('当前站点被远程墓碑删除后，回填第一个存活站点', async () => {
    const transport = new MemoryTransport()
    transport.remote = JSON.stringify({
      version: 2,
      deviceId: 'dev-a',
      exportedAt: Date.now(),
      stores: {
        site: {
          sites: [
            { id: 's1', name: '源1', url: 'https://a.example.com', type: 't0', enabled: true, updatedAt: 1000 },
            { id: 's2', name: '源2', url: 'https://b.example.com', type: 't0', enabled: false, updatedAt: 1000 },
          ],
          currentSiteId: 's1',
        },
      },
      deleted: { site: { s1: 2000 } },
      scalarTs: {},
    })

    const sync = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    await sync.forcePull()

    const site = useSiteStore()
    expect(site.sites.map(s => s.id)).toEqual(['s2'])
    expect(site.currentSiteId).toBe('s2')
    expect(site.currentSite?.id).toBe('s2')
  })

  it('当前站点存活时，保持远程 currentSiteId', async () => {
    const transport = new MemoryTransport()
    transport.remote = JSON.stringify({
      version: 2,
      deviceId: 'dev-a',
      exportedAt: Date.now(),
      stores: {
        site: {
          sites: [
            { id: 's1', name: '源1', url: 'https://a.example.com', type: 't0', enabled: true, updatedAt: 1000 },
            { id: 's2', name: '源2', url: 'https://b.example.com', type: 't0', enabled: true, updatedAt: 1000 },
          ],
          currentSiteId: 's2',
        },
      },
      deleted: {},
      scalarTs: {},
    })

    const sync = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    await sync.forcePull()

    const site = useSiteStore()
    expect(site.sites.map(s => s.id)).toEqual(['s1', 's2'])
    expect(site.currentSiteId).toBe('s2')
  })
})
