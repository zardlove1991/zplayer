/**
 * 喜马拉雅 adapter 单测 —— 最小 fixture 覆盖解析路径与 RSS 回退播放。
 *
 * 响应字段形状按 2026-09-12 live probe 实测构造：
 * - revision/album/v1/simple    → { ret:200, data:{ albumPageMainInfo:{...} } }
 * - revision/album/getTracksList（非 v1）→ { ret:200, data:{ trackTotalCount, tracks:[] } }
 * - album/{id}.xml（RSS）        → 标准 iTunes RSS，guid 形如 xmly_track_<trackId>
 */
import { describe, it, expect, vitest, beforeEach } from 'vitest'
import { XimalayaAdapter, albumIdFromId } from './ximalaya'

class FakeHttp {
  /** url → 响应字符串；未命中路由返回 404 文本 */
  routes: Record<string, string> = {}
  async request<T>(opts: any): Promise<{ data: T, statusCode: number }> {
    const url = String(opts.url)
    for (const [pattern, body] of Object.entries(this.routes)) {
      if (url.includes(pattern)) return { data: body as T, statusCode: 200 }
    }
    return { data: 'not found' as T, statusCode: 404 }
  }
}

function makeAdapter(routes: Record<string, string>) {
  const http = new FakeHttp()
  http.routes = routes
  return http
}

const SIMPLE_JSON = JSON.stringify({
  ret: 200,
  data: {
    albumPageMainInfo: {
      albumTitle: '蕊希电台',
      cover: 'http://imagev2.xmcdn.com/cover.jpg',
      isPaid: false,
      anchorName: '蕊希Erin',
      categoryName: '情感',
    },
  },
})

const TRACKS_JSON = JSON.stringify({
  ret: 200,
  data: {
    trackTotalCount: 3,
    tracks: [
      { index: 1, trackId: 101, title: '第1期', isPaid: false, playCount: 100 },
      { index: 2, trackId: 102, title: '第2期（VIP）', isPaid: true, playCount: 90 },
      { index: 3, trackId: null, title: '坏数据' },
    ],
  },
})

const RSS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title><![CDATA[蕊希电台]]></title>
    <item>
      <title><![CDATA[别的节目]]></title>
      <enclosure length="1" type="audio/x-m4a" url="https://aod.cos.tx.xmcdn.com/other.mp3"/>
      <guid>xmly_track_999</guid>
    </item>
    <item>
      <title><![CDATA[第1期]]></title>
      <enclosure length="16923170" type="audio/x-m4a" url="https://jt.ximalaya.com//GKwR.m4a?channel=rss&amp;track_id=101"/>
      <guid>xmly_track_101</guid>
    </item>
  </channel>
</rss>`

beforeEach(() => {
  vitest.restoreAllMocks()
})

describe('albumIdFromId', () => {
  it('切出 albumId', () => {
    expect(albumIdFromId('ximalaya:321787')).toBe(321787)
  })
  it('非 ximalaya id 抛错', () => {
    expect(() => albumIdFromId('lrts:73463570')).toThrowError(/不是喜马拉雅专辑 id/)
    expect(() => albumIdFromId('https://x')).toThrowError(/不是喜马拉雅专辑 id/)
  })
  it('albumId 非数字抛错', () => {
    expect(() => albumIdFromId('ximalaya:abc')).toThrowError(/albumId/)
  })
})

describe('XimalayaAdapter.fetchShow', () => {
  it('v1/simple → AudioShow（id=ximalaya:<albumId>，情感分类 medium=podcast）', async () => {
    const http = makeAdapter({ 'album/v1/simple': SIMPLE_JSON })
    const show = await new XimalayaAdapter(http as any).fetchShow('ximalaya:321787')
    expect(show.id).toBe('ximalaya:321787')
    expect(show.sourceKind).toBe('ximalaya')
    expect(show.feedUrl).toBe('')
    expect(show.title).toBe('蕊希电台')
    expect(show.author).toBe('蕊希Erin')
    expect(show.cover).toBe('https://imagev2.xmcdn.com/cover.jpg') // http → https
    expect(show.medium).toBe('podcast')
    expect(show.category).toBe('情感')
  })

  it('非 ximalaya id 抛错', async () => {
    const http = makeAdapter({ 'album/v1/simple': SIMPLE_JSON })
    await expect(new XimalayaAdapter(http as any).fetchShow('rss:https://x')).rejects.toThrowError(/不是喜马拉雅专辑 id/)
  })

  it('ret 非 200 抛业务错', async () => {
    const http = makeAdapter({ 'album/v1/simple': JSON.stringify({ ret: 301 }) })
    await expect(new XimalayaAdapter(http as any).fetchShow('ximalaya:1')).rejects.toThrowError(/ret=301/)
  })

  it('缺专辑元数据抛错', async () => {
    const http = makeAdapter({ 'album/v1/simple': JSON.stringify({ ret: 200, data: { albumPageMainInfo: {} } }) })
    await expect(new XimalayaAdapter(http as any).fetchShow('ximalaya:1')).rejects.toThrowError(/缺少元数据/)
  })
})

describe('XimalayaAdapter.fetchEpisodes', () => {
  it('非 v1 曲目列表 → episodes（跳过坏数据，isPaid → isVip）', async () => {
    const http = makeAdapter({ 'album/getTracksList': TRACKS_JSON })
    const page = await new XimalayaAdapter(http as any).fetchEpisodes('ximalaya:321787', 1)
    expect(page.episodes.length).toBe(2) // trackId=null 的跳过
    expect(page.total).toBe(3)
    expect(page.episodes[1].isVip).toBe(true) // isPaid → isVip
    expect(page.hasMore).toBe(false) // 1*30 >= 3：第一页就装下了
  })

  it('hasMore：pageNum*30 < total 才 true，末页 false', async () => {
    const http = makeAdapter({ 'album/getTracksList': TRACKS_JSON })
    const p1 = await new XimalayaAdapter(http as any).fetchEpisodes('ximalaya:1', 1)
    expect(p1.hasMore).toBe(false) // 3 条总量，第 1 页就完了
    // 构造 45 条总量：第 1 页 hasMore=true
    const big = JSON.stringify({
      ret: 200,
      data: {
        trackTotalCount: 45,
        tracks: Array.from({ length: 30 }, (_, i) => ({ index: i + 1, trackId: i + 1, title: `t${i}`, isPaid: false })),
      },
    })
    const http2 = makeAdapter({ 'album/getTracksList': big })
    const p2 = await new XimalayaAdapter(http2 as any).fetchEpisodes('ximalaya:1', 1)
    expect(p2.hasMore).toBe(true)
    expect(p2.episodes.length).toBe(30)
  })

  it('pageNum 拼进请求 URL', async () => {
    const http = makeAdapter({ 'album/getTracksList': TRACKS_JSON })
    const adapter = new XimalayaAdapter(http as any)
    const spy = vitest.spyOn(adapter as any, 'fetchText')
    await adapter.fetchEpisodes('ximalaya:321787', 5)
    expect(String(spy.mock.calls[0][0])).toContain('pageNum=5')
  })
})

describe('XimalayaAdapter.fetchPlayUrl（RSS 回退）', () => {
  it('RSS 命中 guid → enclosure 直链（&amp; 解码）', async () => {
    const http = makeAdapter({ '.xml': RSS_XML })
    const url = await new XimalayaAdapter(http as any).fetchPlayUrl({
      id: '101', showId: 'ximalaya:321787', title: '第1期', audioUrl: '', mimeType: 'audio/mp4',
    })
    expect(url).toBe('https://jt.ximalaya.com//GKwR.m4a?channel=rss&track_id=101')
  })

  it('无 RSS（204 空响应）→ 明确报错', async () => {
    const http = makeAdapter({ '.xml': '' })
    await expect(new XimalayaAdapter(http as any).fetchPlayUrl({
      id: '101', showId: 'ximalaya:1', title: 'x', audioUrl: '', mimeType: 'audio/mp4',
    })).rejects.toThrowError(/未开放播客分发/)
  })

  it('RSS 有但该集不在 → 报错', async () => {
    const http = makeAdapter({ '.xml': RSS_XML })
    await expect(new XimalayaAdapter(http as any).fetchPlayUrl({
      id: '888', showId: 'ximalaya:1', title: 'x', audioUrl: '', mimeType: 'audio/mp4',
    })).rejects.toThrowError(/不在 RSS 直链中/)
  })

  it('非 ximalaya showId 抛错', async () => {
    const http = makeAdapter({ '.xml': RSS_XML })
    await expect(new XimalayaAdapter(http as any).fetchPlayUrl({
      id: '101', showId: 'rss:https://x', title: 'x', audioUrl: '', mimeType: 'audio/mpeg',
    })).rejects.toThrowError(/不属于喜马拉雅/)
  })
})
