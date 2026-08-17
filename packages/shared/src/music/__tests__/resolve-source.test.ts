import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { resolveMusicSource } from '../adapters/factory'
import { useMusicPluginStore } from '../pluginEngine/pluginStore'

describe('music source resolver', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('无内置源时保持 netease 兜底，端点调用侧统一得到空数据', () => {
    const store = useMusicPluginStore()
    store.pruneBuiltinKeys([])

    expect(resolveMusicSource('getHotSongs')).toBe('netease')
  })

  it('netease 未启用时回退到具备目标能力的注册源', () => {
    const store = useMusicPluginStore()
    store.enableBuiltinKeys(['kuwo'])

    expect(resolveMusicSource('getHotSongs')).toBe('kuwo')
    expect(resolveMusicSource('getHotArtists')).toBe('kuwo')
  })

  it('能力冲突时优先 netease', () => {
    const store = useMusicPluginStore()
    store.enableBuiltinKeys(['kuwo', 'netease'])

    expect(resolveMusicSource('getHotSongs')).toBe('netease')
  })
})
