import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { RssAdapter } from './rss'

const __dirname = dirname(fileURLToPath(import.meta.url))
const fixturePath = (name: string) =>
  resolve(__dirname, '__fixtures__', name)

class FakeHttp {
  body: string
  status = 200
  constructor(body: string) { this.body = body }
  async request<T>(opts: any) {
    return { data: this.body, statusCode: this.status } as { data: T, statusCode: number }
  }
  get<T>() { return this.request<T>({} as any).then(r => r.data) }
  post<T>() { return this.request<T>({} as any).then(r => r.data) }
}

function makeAdapter(body: string) {
  return new RssAdapter(new FakeHttp(body) as any)
}

describe('RssAdapter.fetchShow', () => {
  it('解析小宇宙 feed 频道元数据（CDATA + atom + itunes:image）', async () => {
    const body = readFileSync(fixturePath('xiaoyuzhou.xml'), 'utf8')
    const show = await makeAdapter(body).fetchShow('https://feed.xyzfm.space/rqw76368ltwr')
    expect(show.id).toBe('rss:https://feed.xyzfm.space/rqw76368ltwr')
    expect(show.sourceKind).toBe('rss')
    expect(show.title).toBe('小宇宙编辑部')
    expect(show.author).toBe('XYZ')
    expect(show.cover).toBe('https://image.xyzcdn.net/example.jpeg')
    expect(show.category).toBe('Leisure')
    expect(show.language).toBe('zh-cn')
    expect(show.medium).toBe('podcast') // 未声明时回退
    expect(show.lastFetchedAt).toBeGreaterThan(0)
  })

  it('解析喜马拉雅 feed（多 category 合并）', async () => {
    const body = readFileSync(fixturePath('ximalaya.xml'), 'utf8')
    const show = await makeAdapter(body).fetchShow('https://www.ximalaya.com/album/83700322.xml')
    expect(show.title).toBe('（完结）嘉庆十八年：清朝的滑落')
    expect(show.cover).toBe('https://fdfs.xmcdn.com/storages/cover.jpeg')
  })

  it('解析 Typlog feed（podcast:medium + atom:link）', async () => {
    const body = readFileSync(fixturePath('typlog.xml'), 'utf8')
    const show = await makeAdapter(body).fetchShow('https://sspai.typlog.io/feed/audio.xml')
    expect(show.medium).toBe('podcast')
    expect(show.language).toBe('zh')
  })

  it('缺 title 抛错', async () => {
    const body = readFileSync(fixturePath('invalid.xml'), 'utf8')
    await expect(makeAdapter(body).fetchShow('https://x')).rejects.toThrowError(/title/)
  })

  it('非 RSS（无 channel）抛错', async () => {
    await expect(makeAdapter('<root/>').fetchShow('https://x')).rejects.toThrowError(/channel/)
  })
})

describe('RssAdapter.fetchEpisodes', () => {
  it('解析小宇宙 episodes（duration HH:MM:SS + CDATA + pubDate）', async () => {
    const body = readFileSync(fixturePath('xiaoyuzhou.xml'), 'utf8')
    const { episodes: eps } = await makeAdapter(body).fetchEpisodes('https://feed.xyzfm.space/rqw76368ltwr')
    expect(eps).toHaveLength(2)
    expect(eps[0].id).toBe('61cec40cae8664886a6a64b3')
    expect(eps[0].title).toBe('SPACEVOICE 010：2021 PODCAST LOGBOOK')
    expect(eps[0].audioUrl).toBe('https://dts-api.xiaoyuzhoufm.com/track/sample.m4a')
    expect(eps[0].mimeType).toBe('audio/mp4')
    expect(eps[0].size).toBe(8027222)
    expect(eps[0].durationSec).toBe(5 * 60 + 31)
    expect(eps[0].pubDate).toBe(Date.parse('Fri, 31 Dec 2021 08:49:15 GMT'))
    expect(eps[0].showId).toBe('rss:https://feed.xyzfm.space/rqw76368ltwr')
    expect(eps[1].durationSec).toBe(57 * 60 + 42)
  })

  it('解析喜马拉雅 episodes（数字 durationSec）', async () => {
    const body = readFileSync(fixturePath('ximalaya.xml'), 'utf8')
    const { episodes: eps } = await makeAdapter(body).fetchEpisodes('https://www.ximalaya.com/album/83700322.xml')
    expect(eps).toHaveLength(1)
    expect(eps[0].id).toBe('xmly_track_759054499')
    expect(eps[0].durationSec).toBe(11 * 60 + 4)
    expect(eps[0].mimeType).toBe('audio/x-m4a')
    expect(eps[0].artwork).toBe('https://fdfs.xmcdn.com/episode-cover.jpeg')
  })

  it('解析 Typlog episodes（chaptersUrl + numeric duration + 1:26:54 format）', async () => {
    const body = readFileSync(fixturePath('typlog.xml'), 'utf8')
    const { episodes: eps } = await makeAdapter(body).fetchEpisodes('https://sspai.typlog.io/feed/audio.xml')
    expect(eps).toHaveLength(1)
    expect(eps[0].durationSec).toBe(1 * 3600 + 26 * 60 + 54)
    expect(eps[0].chaptersUrl).toBe('https://sspai.typlog.io/episodes/tim-and-nike/chapters.json')
    expect(eps[0].mimeType).toBe('audio/mpeg')
  })

  it('缺 enclosure / guid / title 的 item 被跳过', async () => {
    const xml = `<rss version="2.0"><channel>
      <title>only</title>
      <item><title>no enclosure</title><guid>1</guid></item>
      <item><title>valid</title><enclosure url="x.mp3" type="audio/mpeg" length="100"/><guid>2</guid></item>
      <item><title>no guid</title><enclosure url="y.mp3" type="audio/mpeg" length="100"/></item>
    </channel></rss>`
    const { episodes: eps } = await makeAdapter(xml).fetchEpisodes('https://x')
    expect(eps).toHaveLength(1)
    expect(eps[0].id).toBe('2')
  })

  it('解析无效 duration 字符串时回退 undefined', async () => {
    const xml = `<rss version="2.0"><channel>
      <title>only</title>
      <item>
        <title>bad</title>
        <enclosure url="x.mp3" type="audio/mpeg" length="100"/>
        <guid>g1</guid>
        <itunes:duration xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">not-a-time</itunes:duration>
      </item>
    </channel></rss>`
    const { episodes: eps } = await makeAdapter(xml).fetchEpisodes('https://x')
    expect(eps[0].durationSec).toBeUndefined()
  })

  it('lastFetchedAt 是当前 epoch', async () => {
    const body = readFileSync(fixturePath('xiaoyuzhou.xml'), 'utf8')
    const before = Date.now()
    const show = await makeAdapter(body).fetchShow('https://feed.xyzfm.space/rqw76368ltwr')
    const after = Date.now()
    expect(show.lastFetchedAt).toBeGreaterThanOrEqual(before)
    expect(show.lastFetchedAt).toBeLessThanOrEqual(after)
  })
})
