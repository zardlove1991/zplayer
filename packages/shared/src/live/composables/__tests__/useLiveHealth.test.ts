import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { IptvSource } from '../../types'
import { useIptvStore } from '../../stores/iptv'

const mocks = vi.hoisted(() => ({
  http: vi.fn(),
}))

vi.mock('../../../core', () => ({
  http: mocks.http,
}))

import { useLiveHealth } from '../useLiveHealth'

const M3U = [
  '#EXTM3U',
  '#EXTINF:-1,CCTV-1',
  'https://stream.test/1.m3u8',
  '#EXTINF:-1,CCTV-2',
  'https://stream.test/2.ts',
  '#EXTINF:-1,CCTV-3',
  'https://stream.test/3.mp4',
].join('\n')

const M3U_WITH_PLAYLIST_ROUTE = [
  '#EXTM3U',
  '#EXTINF:-1,CCTV-1',
  'https://stream.test/1.m3u8',
].join('\n')

describe('useLiveHealth', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mocks.http.mockReset()
  })

  it('validates m3u8 manifests and probes direct streams with HEAD', async () => {
    const iptvStore = useIptvStore()
    const source: IptvSource = { id: 's1', name: '测试', url: 'https://source.test/live.m3u', type: 'remote', enabled: true }
    iptvStore.addSource(source)
    mocks.http.mockImplementation(async (options: { url: string, method?: string }) =>
      options.method === 'HEAD'
        ? { data: '', statusCode: 200 }
        : { data: M3U, statusCode: 200 },
    )

    const result = await useLiveHealth().runCheck(source)

    expect(result.status).toBe('healthy')
    expect(mocks.http).toHaveBeenCalledTimes(4)
    const streamRequests = mocks.http.mock.calls.slice(1)
    expect(streamRequests[0][0]).toMatchObject({ method: 'GET', url: 'https://stream.test/1.m3u8' })
    expect(streamRequests.slice(1).every(([options]: any[]) => options.method === 'HEAD')).toBe(true)
  })

  it('rejects an m3u8 URL that returns an HTML error page', async () => {
    const source: IptvSource = {
      id: 's1',
      name: '测试',
      url: 'https://source.test/live.m3u',
      type: 'remote',
      enabled: true,
    }
    mocks.http.mockImplementation(async ({ url }: { url: string }) =>
      url === source.url
        ? { data: M3U_WITH_PLAYLIST_ROUTE, statusCode: 200 }
        : { data: '<html>Service Unavailable</html>', statusCode: 200 })

    const result = await useLiveHealth().runCheck(source)

    expect(result.status).toBe('degraded')
    expect(result.capabilities?.list).toBe('ok')
    expect(result.capabilities?.stream).toBe('fail')
  })
})
