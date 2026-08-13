/**
 * pluginStore 单元测试：插件升级原子性、内置 key 清理。
 */
import { describe, it, expect, beforeEach, beforeAll } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { setPlatformHttp, type HttpClient } from '@zplayer/shared/core'
import { useMusicPluginStore } from '../pluginStore'
import { sha256 } from '../sandbox'

const CODE_V1 = `
module.exports = {
  platform: 'upgrade-demo',
  name: '升级测试 v1',
  version: '1.0.0',
  async search() { return [] },
}
`

const CODE_V2 = CODE_V1.replace('v1', 'v2').replace("'1.0.0'", "'2.0.0'")
const CODE_BAD = `
module.exports = { platform: 'upgrade-demo', version: '3.0.0', syntax error }
`

const mockHttpClient: HttpClient = {
  get: async <T = any>(_url: string, _opts?: any): Promise<T> => ({ data: '' } as T),
  post: async <T = any>(_url: string, _data?: any, _opts?: any): Promise<T> => ({ data: '' } as T),
  request: async <T = any>(_opts: any): Promise<T> => ({ data: '' } as T),
}

describe('music plugin store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  beforeAll(() => {
    setPlatformHttp({
      client: mockHttpClient,
      proxyUrl: (url: string) => url,
      proxyResourceUrl: (url: string) => url,
    })
  })

  it('replacePlugin：升级成功时替换 hash/code，保留 enabled/order/userVariables', async () => {
    const store = useMusicPluginStore()
    const installed = await store.installPlugin(CODE_V1, 'test:v1')
    store.setPluginEnabled(installed.hash, false)
    store.setPluginOrder([installed.hash])
    store.setUserVariables(installed.hash, { quality: 'high' })

    const upgraded = await store.replacePlugin(installed.hash, CODE_V2, 'test:v2')

    expect(upgraded.hash).toBe(sha256(CODE_V2))
    expect(upgraded.platform).toBe('upgrade-demo')
    expect(upgraded.version).toBe('2.0.0')
    expect(upgraded.enabled).toBe(false)
    expect(upgraded.order).toBe(0)
    expect(upgraded.userVariables).toEqual({ quality: 'high' })
    expect(store.plugins).toHaveLength(1)
  })

  it('replacePlugin：新代码 mount 失败时旧插件原样保留', async () => {
    const store = useMusicPluginStore()
    const installed = await store.installPlugin(CODE_V1, 'test:v1')
    const old = { ...installed }

    await expect(store.replacePlugin(installed.hash, CODE_BAD, 'test:bad')).rejects.toThrow('插件解析失败')

    expect(store.plugins).toHaveLength(1)
    expect(store.plugins[0].hash).toBe(old.hash)
    expect(store.plugins[0].code).toBe(CODE_V1)
    expect(store.plugins[0].version).toBe('1.0.0')
  })

  it('replacePlugin：hash 相同（内容未变）时直接返回旧条目，不产生新 hash', async () => {
    const store = useMusicPluginStore()
    const installed = await store.installPlugin(CODE_V1, 'test:v1')

    const result = await store.replacePlugin(installed.hash, CODE_V1, 'test:v1-again')

    expect(result.hash).toBe(installed.hash)
    expect(store.plugins).toHaveLength(1)
  })

  it('pruneBuiltinKeys：清理历史遗留非法 key，保留合法 key', () => {
    const store = useMusicPluginStore()
    store.enableBuiltinKeys(['netease', 'kuwo', 'dead-source', ''])

    const removed = store.pruneBuiltinKeys(['netease', 'kuwo', 'qq'])

    expect(removed).toBe(2)
    expect(store.enabledBuiltinKeys).toEqual(['netease', 'kuwo'])
  })
})
