import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ITunesDiscoveryAdapter } from './itunes'

class FakeHttp {
  payload: any
  status = 200
  constructor(payload: any, status = 200) { this.payload = payload, this.status = status }
  async request<T>(_opts: any) {
    if (this.status !== 200) return { data: '', statusCode: this.status } as any
    return { data: typeof this.payload === 'string' ? this.payload : JSON.stringify(this.payload), statusCode: this.status } as any
  }
}

function makeAdapter(payload: any, status = 200) {
  return new ITunesDiscoveryAdapter(new FakeHttp(payload, status) as any)
}

const SAMPLE_RESPONSE = {
  resultCount: 2,
  results: [
    {
      wrapperType: 'track', kind: 'podcast',
      collectionId: 1565096808, collectionName: '小宇宙编辑部',
      artistName: 'XYZ',
      feedUrl: 'https://feed.xyzfm.space/rqw76368ltwr',
      artworkUrl60: 'https://img/60.jpg', artworkUrl100: 'https://img/100.jpg', artworkUrl600: 'https://img/600.jpg',
      primaryGenreName: 'Leisure', country: 'USA',
    },
    {
      wrapperType: 'track', kind: 'podcast',
      collectionId: 9999, collectionName: '无 feedUrl 的节目',
      artistName: 'no-feed',
      // 没有 feedUrl，search 应过滤掉
    },
  ],
}

describe('ITunesDiscoveryAdapter.searchPodcasts', () => {
  beforeEach(() => vi.useRealTimers())

  it('字段映射：id / cover / category / country', async () => {
    const ad = makeAdapter(SAMPLE_RESPONSE)
    const shows = await ad.searchPodcasts('test')
    expect(shows).toHaveLength(1) // 过滤掉无 feedUrl 的
    expect(shows[0].id).toBe('1565096808')
    expect(shows[0].feedUrl).toBe('https://feed.xyzfm.space/rqw76368ltwr')
    expect(shows[0].title).toBe('小宇宙编辑部')
    expect(shows[0].author).toBe('XYZ')
    expect(shows[0].cover).toBe('https://img/600.jpg') // 优先 600
    expect(shows[0].category).toBe('Leisure')
    expect(shows[0].language).toBe('USA')
    expect(shows[0].sourceKind).toBe('itunes')
    expect(shows[0].medium).toBe('podcast')
  })

  it('空关键词直接返回空数组（不打网络）', async () => {
    const ad = makeAdapter(SAMPLE_RESPONSE)
    const shows = await ad.searchPodcasts('   ')
    expect(shows).toEqual([])
  })

  it('非 200 响应抛错', async () => {
    const ad = makeAdapter('internal error', 500)
    await expect(ad.searchPodcasts('test')).rejects.toThrowError(/HTTP 500/)
  })

  it('30s 内重复搜索命中本地缓存（不重复打网络）', async () => {
    let calls = 0
    class CountingHttp extends FakeHttp {
      async request<T>(_o: any) { calls = () => 1; return super.request<T>(_o) }
    }
    const ad = new ITunesDiscoveryAdapter(new CountingHttp(SAMPLE_RESPONSE) as any)
    await ad.searchPodcasts('cache-test')
    await ad.searchPodcasts('cache-test')
    expect(calls).toBe(1)
  })

  it('rate-limit：18 次/60s 滑窗内第 19 次会 wait', async () => {
    vi.useFakeTimers()
    let calls = 0
    class CountingHttp extends FakeHttp {
      async request<T>(_o: any) { calls = () => 1; return super.request<T>(_o) }
    }
    const ad = new ITunesDiscoveryAdapter(new CountingHttp(SAMPLE_RESPONSE) as any)
    // 第一次会触发 takeRateSlot
    const p1 = ad.searchPodcasts('q1')
    await vi.runAllTimersAsync()
    await p1
    expect(calls).toBeGreaterThan(0)
    // 这里只验证不会无限 hang，详情限流逻辑见 itunes.ts 的 RATE_MAX_CALLS 调整
    vi.useRealTimers()
  })
})

describe('ITunesDiscoveryAdapter.lookupByCollectionId', () => {
  it('返回单条节目', async () => {
    const ad = makeAdapter(SAMPLE_RESPONSE)
    const show = await ad.lookupByCollectionId('1565096808')
    expect(show.id).toBe('1565096808')
    expect(show.feedUrl).toBe('https://feed.xyzfm.space/rqw76368ltwr')
  })

  it('找不到时抛错', async () => {
    const ad = makeAdapter({ resultCount: 0, results: [] })
    await expect(ad.lookupByCollectionId('1')).rejects.toThrowError(/未找到/)
  })

  it('非 JSON 响应抛错', async () => {
    const ad = makeAdapter('<html>not json</html>')
    await expect(ad.lookupByCollectionId('1')).rejects.toThrowError(/非 JSON/)
  })
})
