// packages/shared/src/aggregate-plugin/__tests__/torrent-import.test.ts
// 聚合插件 torrent 通道（磁力网页源）单测：清单 sources.torrent 校验归一（缺 id /
// isExternalEngine 跳过）、builtAt → updatedAt 盖章、重拉幂等（内容同跳过）、
// 用户本地编辑（开关）LWW 保留不回滚、新 builtAt 清单覆盖本地、
// loadAggregatePlugin 加载摘要落 setting store lastStats（磁力计数进文案）。
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { setPlatformHttp, type HttpClient } from '../../core'
import { useTorrentSearchStore } from '../../torrent-search'
import { useSettingStore } from '../../video'
import { applyAggregatePlugin, loadAggregatePlugin, type AggregatePluginManifest } from '../index'

const mockHttpClient: HttpClient = {
  get: async <T = any>(_url: string, _opts?: any): Promise<T> => ({ data: '', statusCode: 200 } as T),
  post: async <T = any>(_url: string, _data?: any, _opts?: any): Promise<T> => ({ data: '', statusCode: 200 } as T),
  request: async <T = any>(_opts: any): Promise<T> => ({ data: '', statusCode: 200 } as T),
}

/** 合法的纸鸢磁力引擎条目（stepConfig 带 request + parser.itemFields.title） */
const VALID_TORRENT_ENTRY = {
  id: 'pm-import-test-1',
  name: '磁力源甲',
  engineUrl: 'https://magnet-one.test',
  stepConfig: {
    request: { url: '/s?q=%SearchKey%' },
    parser: {
      listPointer: '.r',
      itemFields: {
        title: { src: '.t' },
        magnet: { src: 'a[href^=magnet]', action: 'attr:href' },
      },
    },
  },
}

/** 只含 torrent 通道的清单（builtAt 可选盖章） */
function torrentManifest(entries: unknown[], builtAt?: number): AggregatePluginManifest {
  return {
    platform: 'zplayer-aggregate',
    id: 'torrent-import-test',
    name: '磁力导入测试',
    version: '0.0.1',
    ...(typeof builtAt === 'number' ? { builtAt } : {}),
    sources: { torrent: entries },
  } as AggregatePluginManifest

}

const DAV_CONFIG = { url: 'https://dav.test', username: 'u', password: 'p', remotePath: '/sync' }

beforeEach(() => {
  setActivePinia(createPinia())
  // 各 store 开启 pinia persist，测试间 localStorage 可能跨用例恢复状态，从空开始
  localStorage.clear()
  setPlatformHttp({
    client: mockHttpClient,
    proxyUrl: (url: string) => url,
    proxyResourceUrl: (url: string) => url,
  })
})

describe('applyAggregatePlugin torrent 通道', () => {
  it('清单 torrent 条目校验归一：合法导入 1 条，缺 id 与 isExternalEngine 跳过 2 条', async () => {
    const result = await applyAggregatePlugin(torrentManifest([
      VALID_TORRENT_ENTRY,
      { name: '缺 id 的条目', engineUrl: 'https://magnet-two.test', stepConfig: VALID_TORRENT_ENTRY.stepConfig },
      {
        id: 'pm-external-1',
        name: '外部跳转源',
        isExternalEngine: true,
        engineUrl: 'https://external.test',
        stepConfig: VALID_TORRENT_ENTRY.stepConfig,
      },
    ]))
    expect(result.total.torrent).toBe(3)
    expect(result.added.torrent).toBe(1)
    expect(result.skipped.torrent).toBe(2)

    const store = useTorrentSearchStore()
    expect(store.sources).toHaveLength(1)
    expect(store.sources[0]).toMatchObject({
      id: 'pm-import-test-1',
      name: '磁力源甲',
      kind: 'web',
      baseURL: 'https://magnet-one.test',
      enabled: true,
    })
    // 引擎规则已展平（request.url → searchPath）
    expect(store.sources[0].rule?.searchPath).toBe('/s?q=%SearchKey%')
  })

  it('manifest.builtAt 盖章为导入源的 updatedAt', async () => {
    await applyAggregatePlugin(torrentManifest([VALID_TORRENT_ENTRY], 1000))
    expect(useTorrentSearchStore().sources[0].updatedAt).toBe(1000)
  })

  it('同 manifest 重跑（同 builtAt）：内容相同跳过，不重复入库', async () => {
    const manifest = torrentManifest([VALID_TORRENT_ENTRY], 1000)
    await applyAggregatePlugin(manifest)
    const second = await applyAggregatePlugin(manifest)
    expect(second.added.torrent).toBe(0)
    expect(second.skipped.torrent).toBe(1)
    expect(useTorrentSearchStore().sources).toHaveLength(1)
  })

  it('用户本地编辑（开关）LWW 保留：重拉同 manifest 不回滚本地状态', async () => {
    await applyAggregatePlugin(torrentManifest([VALID_TORRENT_ENTRY], 1000))
    const store = useTorrentSearchStore()
    // 本地 toggle：enabled 翻转 + updatedAt 盖 Date.now()（远大于清单 builtAt）
    store.toggleSource(VALID_TORRENT_ENTRY.id)
    expect(store.sources[0].enabled).toBe(false)

    const second = await applyAggregatePlugin(torrentManifest([VALID_TORRENT_ENTRY], 1000))
    // 清单更旧 → 不覆盖，计入 skipped
    expect(second.added.torrent).toBe(0)
    expect(second.skipped.torrent).toBe(1)
    expect(store.sources[0].enabled).toBe(false)
    expect(store.sources[0].updatedAt).toBeGreaterThan(1000)
  })

  it('新 builtAt + 改名：清单覆盖本地（incoming.updatedAt 更新胜出）', async () => {
    await applyAggregatePlugin(torrentManifest([VALID_TORRENT_ENTRY], 1000))
    const renamed = { ...VALID_TORRENT_ENTRY, name: '磁力源甲改名' }
    const second = await applyAggregatePlugin(torrentManifest([renamed], 2000))
    expect(second.added.torrent).toBe(0)

    const store = useTorrentSearchStore()
    expect(store.sources).toHaveLength(1)
    expect(store.sources[0].name).toBe('磁力源甲改名')
    expect(store.sources[0].updatedAt).toBe(2000)
  })

  it('loadAggregatePlugin 加载摘要落 lastStats（含「磁力」计数）', async () => {
    const result = await loadAggregatePlugin(
      async () => `module.exports = ${JSON.stringify(torrentManifest([VALID_TORRENT_ENTRY], 3000))}`,
      DAV_CONFIG,
    )
    expect(result.added.torrent).toBe(1)
    expect(useSettingStore().aggregatePlugin.lastStats).toContain('磁力')
  })
})
