import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ITunesDiscoveryAdapter, resetItunesDiscoveryStateForTests } from './itunes'

class FakeHttp {
  calls = 0

  constructor(
    private readonly payload: unknown,
    private readonly status = 200,
  ) {}

  async request<T>() {
    this.calls++
    if (this.status < 200 || this.status >= 300) {
      return { data: '', statusCode: this.status } as any
    }
    const data = typeof this.payload === 'string'
      ? this.payload
      : JSON.stringify(this.payload)
    return { data, statusCode: this.status } as any
  }

  get<T>() {
    return this.request<T>()
  }

  post<T>() {
    return this.request<T>()
  }
}

const SAMPLE_RESPONSE = {
  resultCount: 2,
  results: [
    {
      wrapperType: 'track',
      kind: 'podcast',
      collectionId: 1565096808,
      collectionName: '小宇宙编辑部',
      artistName: 'XYZ',
      feedUrl: 'https://feed.xyzfm.space/rqw76368ltwr',
      artworkUrl60: 'https://img/60.jpg',
      artworkUrl100: 'https://img/100.jpg',
      artworkUrl600: 'https://img/600.jpg',
      primaryGenreName: 'Leisure',
      country: 'USA',
    },
    {
      wrapperType: 'track',
      kind: 'podcast',
      collectionId: 9999,
      collectionName: '无 feedUrl 的节目',
      artistName: 'no-feed',
    },
  ],
}

beforeEach(() => {
  resetItunesDiscoveryStateForTests()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('ITunesDiscoveryAdapter.searchPodcasts', () => {
  it('字段映射：id / cover / category / country', async () => {
    const http = new FakeHttp(SAMPLE_RESPONSE)
    const shows = await new ITunesDiscoveryAdapter(http as any).searchPodcasts('field-mapping')

    expect(shows).toHaveLength(1)
    expect(shows[0]).toMatchObject({
      id: '1565096808',
      sourceKind: 'itunes',
      feedUrl: 'https://feed.xyzfm.space/rqw76368ltwr',
      title: '小宇宙编辑部',
      author: 'XYZ',
      cover: 'https://img/600.jpg',
      category: 'Leisure',
      language: 'USA',
      medium: 'podcast',
    })
  })

  it('空关键词直接返回空数组（不打网络）', async () => {
    const http = new FakeHttp(SAMPLE_RESPONSE)
    const shows = await new ITunesDiscoveryAdapter(http as any).searchPodcasts('   ')

    expect(shows).toEqual([])
    expect(http.calls).toBe(0)
  })

  it('非 2xx 响应抛错', async () => {
    const http = new FakeHttp('internal error', 500)
    await expect(new ITunesDiscoveryAdapter(http as any).searchPodcasts('http-error'))
      .rejects.toThrowError('HTTP 500')
  })

  it('30s 内重复搜索命中本地缓存（不重复打网络）', async () => {
    const http = new FakeHttp(SAMPLE_RESPONSE)
    const adapter = new ITunesDiscoveryAdapter(http as any)

    await adapter.searchPodcasts('cache-test')
    await adapter.searchPodcasts('cache-test')
    expect(http.calls).toBe(1)
  })

  it('rate-limit：18 次/60s 滑窗内第 19 次会等待', async () => {
    vi.useFakeTimers()
    const http = new FakeHttp(SAMPLE_RESPONSE)
    const adapter = new ITunesDiscoveryAdapter(http as any)

    await Promise.all(Array.from(
      { length: 18 },
      (_, index) => adapter.searchPodcasts(`rate-${index}`),
    ))
    expect(http.calls).toBe(18)

    const delayed = adapter.searchPodcasts('rate-delayed')
    await vi.advanceTimersByTimeAsync(0)
    expect(http.calls).toBe(18)

    await vi.advanceTimersByTimeAsync(60_100)
    await delayed
    expect(http.calls).toBe(19)
  })
})

describe('ITunesDiscoveryAdapter.lookupByCollectionId', () => {
  it('返回单条节目', async () => {
    const http = new FakeHttp(SAMPLE_RESPONSE)
    const show = await new ITunesDiscoveryAdapter(http as any).lookupByCollectionId('1565096808')

    expect(show.id).toBe('1565096808')
    expect(show.feedUrl).toBe('https://feed.xyzfm.space/rqw76368ltwr')
  })

  it('找不到时抛错', async () => {
    const http = new FakeHttp({ resultCount: 0, results: [] })
    await expect(new ITunesDiscoveryAdapter(http as any).lookupByCollectionId('missing'))
      .rejects.toThrowError(/未找到/)
  })

  it('非 JSON 响应抛错', async () => {
    const http = new FakeHttp('<html>not json</html>')
    await expect(new ITunesDiscoveryAdapter(http as any).lookupByCollectionId('invalid-json'))
      .rejects.toThrowError(/非 JSON/)
  })
})
