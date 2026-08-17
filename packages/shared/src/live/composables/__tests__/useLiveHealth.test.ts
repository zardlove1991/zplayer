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
  'https://stream.test/2.m3u8',
  '#EXTINF:-1,CCTV-3',
  'https://stream.test/3.m3u8',
].join('\n')

describe('useLiveHealth', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mocks.http.mockReset()
  })

  it('probes sampled streams with HEAD requests', async () => {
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
    expect(mocks.http.mock.calls.filter(([options]: any[]) => options.method === 'HEAD')).toHaveLength(3)
  })
})
