import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useChannelStore } from '../../stores/channel'
import { useEpgStore } from '../../stores/epg'
import { useIptvStore } from '../../stores/iptv'

const mocks = vi.hoisted(() => ({
  http: vi.fn(),
}))

vi.mock('../../../core', () => ({
  http: mocks.http,
}))

import { useLiveSourceSync } from '../useLiveSourceSync'

const M3U = [
  '#EXTM3U',
  '#EXTINF:-1 group-title="央视",CCTV-1',
  'https://stream.test/cctv1.m3u8',
].join('\n')

describe('useLiveSourceSync', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mocks.http.mockReset()
  })

  it('synces channels and updates source metadata', async () => {
    const iptvStore = useIptvStore()
    iptvStore.addSource({ id: 's1', name: '测试', url: 'https://source.test/live.m3u', type: 'remote', enabled: true })
    mocks.http.mockResolvedValue({ data: M3U, statusCode: 200 })

    const result = await useLiveSourceSync().syncSource('s1')

    expect(result.ok).toBe(true)
    expect(result.channels).toHaveLength(1)
    expect(useChannelStore().channels.map(channel => channel.name)).toEqual(['CCTV-1'])
    expect(iptvStore.sources[0]?.lastSyncAt).toBeGreaterThan(0)
  })

  it('keeps old channels when request fails', async () => {
    const iptvStore = useIptvStore()
    const channelStore = useChannelStore()
    iptvStore.addSource({
      id: 's1',
      name: '测试',
      url: 'https://source.test/live.m3u',
      type: 'remote',
      enabled: true,
      lastSyncAt: 123,
    })
    channelStore.setChannels([{
      id: 'old',
      name: '旧频道',
      group: '旧分组',
      routes: [{ url: 'https://old.test/live.m3u8' }],
      iptvSourceId: 's1',
    }])
    mocks.http.mockRejectedValue(new Error('network down'))

    const result = await useLiveSourceSync().syncSource('s1')

    expect(result.ok).toBe(false)
    expect(result.error).toBe('network down')
    expect(channelStore.channels).toHaveLength(1)
    expect(channelStore.channels[0]?.name).toBe('旧频道')
    expect(iptvStore.sources[0]?.lastSyncAt).toBe(123)
  })

  it('keeps old channels for an empty playlist', async () => {
    const iptvStore = useIptvStore()
    const channelStore = useChannelStore()
    iptvStore.addSource({
      id: 's1',
      name: '测试',
      url: 'https://source.test/live.m3u',
      type: 'remote',
      enabled: true,
      lastSyncAt: 123,
    })
    channelStore.setChannels([{
      id: 'old',
      name: '旧频道',
      group: '旧分组',
      routes: [{ url: 'https://old.test/live.m3u8' }],
      iptvSourceId: 's1',
    }])
    mocks.http.mockResolvedValue({ data: '#EXTM3U\n', statusCode: 200 })

    const result = await useLiveSourceSync().syncSource('s1')

    expect(result.ok).toBe(false)
    expect(result.error).toBe('频道列表为空或格式无法解析')
    expect(channelStore.channels[0]?.name).toBe('旧频道')
    expect(iptvStore.sources[0]?.lastSyncAt).toBe(123)
  })

  it('reuses an in-flight request for the same source', async () => {
    const iptvStore = useIptvStore()
    iptvStore.addSource({ id: 's1', name: '测试', url: 'https://source.test/live.m3u', type: 'remote', enabled: true })
    let resolveRequest: (value: { data: string, statusCode: number }) => void = () => {}
    mocks.http.mockReturnValue(new Promise(resolve => (resolveRequest = resolve)))

    const { syncSource, syncingSourceIds } = useLiveSourceSync()
    const first = syncSource('s1')
    const second = syncSource('s1')

    expect(syncingSourceIds.value.has('s1')).toBe(true)
    resolveRequest({ data: M3U, statusCode: 200 })
    await Promise.all([first, second])

    expect(first).toBe(second)
    expect(mocks.http).toHaveBeenCalledTimes(1)
    expect(syncingSourceIds.value.has('s1')).toBe(false)
  })

  it('waits for an in-flight sync without starting a new request', async () => {
    const iptvStore = useIptvStore()
    iptvStore.addSource({ id: 's1', name: '测试', url: 'https://source.test/live.m3u', type: 'remote', enabled: true })
    let resolveRequest: (value: { data: string, statusCode: number }) => void = () => {}
    mocks.http.mockReturnValue(new Promise(resolve => (resolveRequest = resolve)))

    const { syncSource, whenSourceSynced } = useLiveSourceSync()
    const syncTask = syncSource('s1')
    const waitTask = whenSourceSynced('s1')
    resolveRequest({ data: M3U, statusCode: 200 })
    const [syncResult, waitResult] = await Promise.all([syncTask, waitTask])

    expect(waitResult).toBe(syncResult)
    expect(mocks.http).toHaveBeenCalledTimes(1)
    await expect(whenSourceSynced('s1')).resolves.toBeNull()
  })

  it('does not commit channels when the source is deleted while syncing', async () => {
    const iptvStore = useIptvStore()
    const channelStore = useChannelStore()
    iptvStore.addSource({ id: 's1', name: '测试', url: 'https://source.test/live.m3u', type: 'remote', enabled: true })
    let resolveRequest: (value: { data: string, statusCode: number }) => void = () => {}
    mocks.http.mockReturnValue(new Promise(resolve => (resolveRequest = resolve)))

    const pending = useLiveSourceSync().syncSource('s1')
    iptvStore.removeSource('s1')
    channelStore.removeChannelsBySource('s1')
    resolveRequest({ data: M3U, statusCode: 200 })
    const result = await pending

    expect(result.ok).toBe(false)
    expect(result.error).toBe('直播源已删除')
    expect(channelStore.channels).toHaveLength(0)
  })

  it('does not replace the current EPG when refreshing another source', async () => {
    const iptvStore = useIptvStore()
    const epgStore = useEpgStore()
    iptvStore.addSource({ id: 's1', name: '当前源', url: 'https://source.test/a.m3u', type: 'remote', enabled: true })
    iptvStore.addSource({ id: 's2', name: '备用源', url: 'https://source.test/b.m3u', type: 'remote', enabled: true })
    iptvStore.setCurrentSource('s1')
    epgStore.currentEpgUrl = 'https://source.test/epg.xml'
    mocks.http.mockResolvedValue({ data: M3U, statusCode: 200 })

    const result = await useLiveSourceSync().syncSource('s2')

    expect(result.ok).toBe(true)
    expect(epgStore.currentEpgUrl).toBe('https://source.test/epg.xml')
  })

  it('does not commit channels when the source URL changes while syncing', async () => {
    const iptvStore = useIptvStore()
    const channelStore = useChannelStore()
    iptvStore.addSource({ id: 's1', name: '测试', url: 'https://source.test/old.m3u', type: 'remote', enabled: true })
    let resolveRequest: (value: { data: string, statusCode: number }) => void = () => {}
    mocks.http.mockReturnValue(new Promise(resolve => (resolveRequest = resolve)))

    const pending = useLiveSourceSync().syncSource('s1')
    iptvStore.updateSource('s1', { url: 'https://source.test/new.m3u' })
    resolveRequest({ data: M3U, statusCode: 200 })
    const result = await pending

    expect(result.ok).toBe(false)
    expect(result.error).toBe('直播源地址已变更')
    expect(channelStore.channels).toHaveLength(0)
  })
})
