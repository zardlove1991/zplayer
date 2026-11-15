// packages/shared/src/torrent-search/__tests__/torrent-search.test.ts
// 单测：URL 规范化 / infohash 工具（含 RFC4648 base32 向量）/ Torznab RSS 归一化 /
// caps 解析 / torrents-csv 归一化 / 多源合并去重 / store CRUD / composable 多源编排 /
// useSync 隐私红线（源配置与搜索历史不得进云同步）。
// XML 夹具按 Torznab 公开协议构造（RSS 2.0 + torznab: 命名空间）；真实实例样例待验收期补档。
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../core'
import { setPlatformHttp } from '../../core'
import {
  TorrentSearchError, base32ToHex, capsTorznab, extractMagnetDn, magnetFromInfohash, mergeSearchResults,
  normalizeImdbId, normalizeInfohash, normalizeTorrentsCsvBaseUrl, normalizeTorznabEndpoint, parseMagnetInfohash,
  parseReleaseName, parseTorznabCaps, parseTorznabFeed, searchApibay, searchPansou, searchSource, searchTorznab, searchTorrentsCsv,
} from '../client'
import { APIBAY_DEFAULT_BASE_URL } from '../types'
import type { TorrentSearchResult } from '../types'
import { useTorrentSearch } from '../composables/useTorrentSearch'
import { tmdbHitMatchesRelease, useTorrentMeta } from '../composables/useTorrentMeta'
import {
  shouldEnrichResult, splitTorrentResultsByRelevance,
} from '../composables/useTorrentSearch'
import { TORRENT_SEARCH_MAX_HISTORY, useTorrentSearchStore } from '../stores/torrent-search'
import { usePanStore } from '../../pan/stores/pan'

// ─────────────────────────── 夹具 ───────────────────────────

const HEX_A = '0123456789abcdef0123456789abcdef01234567'
// RFC4648 校验过的向量：base32(0123456789abcdef0123456789abcdef01234567)
const B32_A = 'AERUKZ4JVPG66AJDIVTYTK6N54ASGRLH'
const HEX_ZERO = '0000000000000000000000000000000000000000'
const B32_ZERO = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const HEX_FF = 'ffffffffffffffffffffffffffffffffffffffff'
const B32_FF = '77777777777777777777777777777777'

const TORZNAB_FEED = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
  <channel>
    <title>My Indexer</title>
    <item>
      <title>Name.2026.1080p.WEB-DL</title>
      <link>https://example.org/details/1</link>
      <pubDate>Mon, 01 Sep 2026 12:00:00 +0800</pubDate>
      <enclosure url="magnet:?xt=urn:btih:0123456789ABCDEF0123456789ABCDEF01234567&amp;tr=udp%3A%2F%2Ftracker.example%2Fannounce" length="1468006400" type="application/x-bittorrent"/>
      <torznab:attr name="seeders" value="42"/>
      <torznab:attr name="peers" value="50"/>
      <torznab:attr name="category" value="2000"/>
      <torznab:attr name="infohash" value="0123456789ABCDEF0123456789ABCDEF01234567"/>
    </item>
    <item>
      <title><![CDATA[CDATA 名称 第二条]]></title>
      <guid isPermaLink="false">guid-2</guid>
      <link>https://example.org/details/2</link>
      <torznab:attr name="seeders" value="7"/>
      <torznab:attr name="infohash" value="${B32_ZERO}"/>
    </item>
    <item>
      <title>仅详情页链接 第三条</title>
      <link>https://example.org/details/3</link>
    </item>
    <item>
      <title>仅 infohash 第四条</title>
      <torznab:attr name="infohash" value="${B32_FF}"/>
    </item>
  </channel>
</rss>`

const TORZNAB_ERROR_AUTH = `<?xml version="1.0" encoding="UTF-8"?>
<error code="101" description="Missing authentication"/>`

const TORZNAB_ERROR_PARAM = `<?xml version="1.0" encoding="UTF-8"?>
<error code="201" description="Incorrect parameter"/>`

const TORZNAB_CAPS = `<?xml version="1.0" encoding="UTF-8"?>
<caps>
  <server version="1.0" title="bitmagnet"/>
  <searching><search available="yes" supportedParams="q"/></searching>
</caps>`

const CSV_BODY = {
  torrents: [
    { infohash: HEX_A, name: 'Some Torrent', size_bytes: 1234, created_unix: 1788000000, seeders: 5, leechers: 1, completed: 9 },
    { name: '无 infohash 条目' },
  ],
}

const SRC = { sourceId: 'src-1', sourceName: '测试源' }

// apibay 返回形态（2026-09-27 实测 apibay.org：全字段字符串数字、info_hash 大写、
// 零结果是 name="No results found" 的占位条目）
const HEX_B = 'abcdef0123456789abcdef0123456789abcdef01'
const APBAY_BODY = [
  {
    name: 'Apibay Only 2020 1080p BluRay x264',
    info_hash: HEX_B.toUpperCase(),
    leechers: '2',
    seeders: '11',
    size: '999999',
    num_files: '3',
    added: '1700000000',
    status: 'vip',
    category: '207',
    imdb: 'tt0000001',
  },
]
const APBAY_EMPTY_BODY = [{ name: 'No results found', info_hash: '', leechers: '0', seeders: '0' }]

// pansou /api/search 信封（形态照 pan-client.test.ts 实测契约：code/message/data 信封）
const PANSOU_MAGNET_BODY = {
  code: 0,
  message: 'success',
  data: {
    total: 1,
    results: [
      {
        message_id: '1',
        channel: 'tg:demo',
        datetime: '2026-09-01T12:00:00Z',
        title: '频道消息标题',
        links: [
          { type: 'magnetic', url: `magnet:?xt=urn:btih:${HEX_A}&dn=Movie.2026.1080p`, datetime: '2026-09-01 08:00' },
          { type: 'quark', url: 'https://pan.quark.cn/s/abc' },
          { type: 'magnetic', url: 'magnet:?xt=urn:btih:nothexnotb32not40' },
        ],
      },
    ],
  },
}

// ─────────────────────────── HTTP 桩 ───────────────────────────

class FakeHttpClient implements HttpClient {
  requestImpl: (options: HttpRequestOptions) => Promise<HttpResponse<any>> = async () => ({ data: {}, statusCode: 200 })
  lastUrl = ''

  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    this.lastUrl = options.url
    return this.requestImpl(options)
  }

  async get<T = any>(url: string, opts?: any): Promise<T> {
    return (await this.request({ url, method: 'GET', ...opts })).data
  }

  async post<T = any>(url: string, data?: any, opts?: any): Promise<T> {
    return (await this.request({ url, method: 'POST', data, ...opts })).data
  }
}

const fake = new FakeHttpClient()

beforeEach(() => {
  setActivePinia(createPinia())
  setPlatformHttp({
    client: fake,
    proxyUrl: (u: string) => u,
    proxyResourceUrl: (u: string) => u,
  })
  fake.requestImpl = async () => ({ data: {}, statusCode: 200 })
  fake.lastUrl = ''
})

// ─────────────────────────── URL 规范化 ───────────────────────────

describe('normalizeTorznabEndpoint', () => {
  it('补 http 协议、剥离已知 query（apikey/t/q）、保留自定义参数', () => {
    expect(normalizeTorznabEndpoint('192.168.1.10:9696/lidarr/api?apikey=SECRET&t=search&q=x'))
      .toBe('http://192.168.1.10:9696/lidarr/api')
    expect(normalizeTorznabEndpoint('https://bm.local:3333/torznab/api?custom=keep&apikey=x'))
      .toBe('https://bm.local:3333/torznab/api?custom=keep')
  })

  it('参数名大小写不敏感剥离（Jackett 复制形态）', () => {
    expect(normalizeTorznabEndpoint('http://127.0.0.1:9117/api/v2.0/indexers/all/results/torznab/api?APIKEY=x&T=search'))
      .toBe('http://127.0.0.1:9117/api/v2.0/indexers/all/results/torznab/api')
  })

  it('空地址 / 非 http 协议拒绝（kind: config）', () => {
    expect(() => normalizeTorznabEndpoint('  ')).toThrow(TorrentSearchError)
    expect(() => normalizeTorznabEndpoint('ftp://x/y')).toThrow(TorrentSearchError)
  })

  it('协议合法但 URL 非法（含空格）→ config 错误，不带病放行', () => {
    expect(() => normalizeTorznabEndpoint('http://a b/torznab/api')).toThrow(
      expect.objectContaining({ kind: 'config' }),
    )
  })
})

describe('normalizeTorrentsCsvBaseUrl', () => {
  it('容忍粘贴完整 /service/search 端点，归一为服务根', () => {
    expect(normalizeTorrentsCsvBaseUrl('http://tc.local:9090')).toBe('http://tc.local:9090')
    expect(normalizeTorrentsCsvBaseUrl('http://tc.local:9090/service/search')).toBe('http://tc.local:9090')
    expect(normalizeTorrentsCsvBaseUrl('http://tc.local:9090/service/search/')).toBe('http://tc.local:9090')
  })
})

// ─────────────────────────── infohash 工具 ───────────────────────────

describe('infohash 工具', () => {
  it('base32ToHex 与 RFC4648 向量一致', () => {
    expect(base32ToHex(B32_A)).toBe(HEX_A)
    expect(base32ToHex(B32_ZERO)).toBe(HEX_ZERO)
    expect(base32ToHex(B32_FF)).toBe(HEX_FF)
    expect(base32ToHex('包含非法字符1')).toBeNull()
    expect(base32ToHex('ABC')).toBeNull() // 解不出 20 字节
  })

  it('normalizeInfohash：hex 大小写归一 / base32 转 hex / 非法拒绝', () => {
    expect(normalizeInfohash('0123456789ABCDEF0123456789ABCDEF01234567')).toBe(HEX_A)
    expect(normalizeInfohash(` ${B32_A} `)).toBe(HEX_A)
    expect(normalizeInfohash('short')).toBeNull()
    expect(normalizeInfohash(42)).toBeNull()
  })

  it('magnet 双向：解析 xt（大小写）与拼装（dn 编码）', () => {
    expect(parseMagnetInfohash('magnet:?xt=urn:btih:0123456789ABCDEF0123456789ABCDEF01234567&dn=x')).toBe(HEX_A)
    expect(parseMagnetInfohash(`magnet:?xt=urn:btih:${B32_A}&tr=udp%3A%2F%2Fx`)).toBe(HEX_A)
    expect(parseMagnetInfohash('magnet:?dn=only')).toBeNull()
    expect(magnetFromInfohash(HEX_A, 'Some Torrent')).toBe(`magnet:?xt=urn:btih:${HEX_A}&dn=Some%20Torrent`)
    expect(magnetFromInfohash(HEX_A)).toBe(`magnet:?xt=urn:btih:${HEX_A}`)
  })
})

// ─────────────────────────── Torznab 解析 ───────────────────────────

describe('parseTorznabFeed', () => {
  const items = () => parseTorznabFeed(TORZNAB_FEED, SRC)

  it('item1：enclosure magnet + attrs 齐全', () => {
    const r = items()[0]
    expect(r.name).toBe('Name.2026.1080p.WEB-DL')
    expect(r.magnetURI).toBe('magnet:?xt=urn:btih:0123456789ABCDEF0123456789ABCDEF01234567&tr=udp%3A%2F%2Ftracker.example%2Fannounce')
    expect(r.infoHash).toBe(HEX_A)
    expect(r.size).toBe(1468006400)
    expect(r.seeders).toBe(42)
    expect(r.leechers).toBe(8) // peers(50) - seeders(42)，attr leechers 缺失时推算
    expect(r.category).toBe('电影')
    expect(r.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(r.pageUrl).toBe('https://example.org/details/1')
    expect(r.downloadable).toBe(true)
    expect(r.key).toBe(HEX_A)
  })

  it('item2：CDATA 标题 + base32 infohash 自动拼 magnet', () => {
    const r = items()[1]
    expect(r.name).toBe('CDATA 名称 第二条')
    expect(r.infoHash).toBe(HEX_ZERO)
    expect(r.magnetURI).toBe(`magnet:?xt=urn:btih:${HEX_ZERO}&dn=${encodeURIComponent('CDATA 名称 第二条')}`)
    expect(r.downloadable).toBe(true)
  })

  it('item3：无 magnet 无 infohash 保留为不可下载（pageUrl 兜底）', () => {
    const r = items()[2]
    expect(r.downloadable).toBe(false)
    expect(r.pageUrl).toBe('https://example.org/details/3')
    expect(r.magnetURI).toBeUndefined()
    expect(r.key).toBe('src-1|https://example.org/details/3')
  })

  it('item4：仅 infohash，无 link', () => {
    const r = items()[3]
    expect(r.infoHash).toBe(HEX_FF)
    expect(r.magnetURI).toBe(`magnet:?xt=urn:btih:${HEX_FF}&dn=${encodeURIComponent('仅 infohash 第四条')}`)
    expect(r.pageUrl).toBeUndefined()
  })

  it('2xx 内的 <error> 节点：10x → auth，2xx → http', () => {
    expect(() => parseTorznabFeed(TORZNAB_ERROR_AUTH, SRC)).toThrow(expect.objectContaining({ kind: 'auth' }))
    expect(() => parseTorznabFeed(TORZNAB_ERROR_PARAM, SRC)).toThrow(expect.objectContaining({ kind: 'http' }))
  })

  it('非 RSS / 缺 channel → parse 错误', () => {
    expect(() => parseTorznabFeed('<html><body>502 Bad Gateway</body></html>', SRC))
      .toThrow(expect.objectContaining({ kind: 'parse' }))
  })
})

describe('parseTorznabCaps', () => {
  it('解析 server title 与 search available', () => {
    const caps = parseTorznabCaps(TORZNAB_CAPS)
    expect(caps.title).toBe('bitmagnet')
    expect(caps.searchAvailable).toBe(true)
  })

  it('缺 caps 节点 → parse 错误', () => {
    expect(() => parseTorznabCaps('<html>ok</html>')).toThrow(expect.objectContaining({ kind: 'parse' }))
  })

  it('caps 的 2xx <error> 节点 → auth（与 feed 同映射，鉴权失败不再误报格式问题）', () => {
    expect(() => parseTorznabCaps('<?xml version="1.0"?><error code="101" description="Invalid APIKEY"/>'))
      .toThrow(expect.objectContaining({ kind: 'auth' }))
  })
})

describe('searchTorznab（HTTP 桩）', () => {
  it('拼参正确（t=search / apikey / limit）并返回归一化结果', async () => {
    fake.requestImpl = async () => ({ data: TORZNAB_FEED, statusCode: 200 })
    const results = await searchTorznab(
      { endpoint: 'http://bm.local:3333/torznab/api', apiKey: 'KEY', ...SRC },
      '关键词',
    )
    expect(fake.lastUrl).toContain('http://bm.local:3333/torznab/api?')
    expect(fake.lastUrl).toContain('t=search')
    expect(fake.lastUrl).toContain('apikey=KEY')
    expect(fake.lastUrl).toContain('q=%E5%85%B3%E9%94%AE%E8%AF%8D')
    expect(fake.lastUrl).toContain('limit=100')
    expect(results).toHaveLength(4)
  })

  it('401 → auth 错误', async () => {
    fake.requestImpl = async () => ({ data: 'denied', statusCode: 401 })
    await expect(searchTorznab({ endpoint: 'http://bm.local/torznab/api', ...SRC }, 'kw'))
      .rejects.toThrow(expect.objectContaining({ kind: 'auth' }))
  })
})

// ─────────────────────────── torrents-csv ───────────────────────────

describe('searchTorrentsCsv', () => {
  it('GET /service/search 并归一化（无 infohash 条目 downloadable: false）', async () => {
    fake.requestImpl = async () => ({ data: CSV_BODY, statusCode: 200 })
    const results = await searchTorrentsCsv({ baseURL: 'http://tc.local:9090', ...SRC }, 'Some')
    expect(fake.lastUrl).toBe(`http://tc.local:9090/service/search?q=Some&size=100`)
    expect(results).toHaveLength(2)
    expect(results[0].magnetURI).toBe(`magnet:?xt=urn:btih:${HEX_A}&dn=Some%20Torrent`)
    expect(results[0].size).toBe(1234)
    expect(results[0].seeders).toBe(5)
    expect(results[0].publishedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(results[1].downloadable).toBe(false)
    expect(results[1].key).toBe('src-1|无 infohash 条目')
  })

  it('缺 torrents 字段（误配成别的端点）→ parse 错误', async () => {
    fake.requestImpl = async () => ({ data: '<html>not json</html>', statusCode: 200 })
    await expect(searchTorrentsCsv({ baseURL: 'http://tc.local', ...SRC }, 'kw'))
      .rejects.toThrow(expect.objectContaining({ kind: 'parse' }))
  })
})

// ─────────────────────────── TMDB 增强的解析底座 ───────────────────────────

describe('normalizeImdbId', () => {
  it('tt + 7~8 位数字通过，空串/其他格式拒绝', () => {
    expect(normalizeImdbId('tt0816692')).toBe('tt0816692')
    expect(normalizeImdbId(' tt1375666 ')).toBe('tt1375666')
    expect(normalizeImdbId('')).toBeUndefined()
    expect(normalizeImdbId('tt123')).toBeUndefined()
    expect(normalizeImdbId('tt0816692extra')).toBeUndefined()
    expect(normalizeImdbId(42)).toBeUndefined()
  })
})

describe('parseReleaseName（TMDB 搜索兜底的片名/年份提取）', () => {
  it('点分隔 release 名：取独立年份前串', () => {
    expect(parseReleaseName('Interstellar.2014.2160p.PROPER.IMAX.REMUX')).toEqual({ title: 'Interstellar', year: '2014' })
    expect(parseReleaseName('The.Matrix.1999.1080p.BluRay.x264')).toEqual({ title: 'The Matrix', year: '1999' })
  })
  it('年份前后非数字才认（分辨率/编码数字不吃掉）', () => {
    expect(parseReleaseName('Movie2160p.2019.x265')).toEqual({ title: 'Movie2160p', year: '2019' })
  })
  it('无年份整名返回', () => {
    expect(parseReleaseName('Some.Documentary.1080p')).toEqual({ title: 'Some Documentary 1080p' })
  })
})

// ─────────────────────────── 内置 TPB 索引（apibay） ───────────────────────────

describe('searchApibay（内置 TPB 索引源）', () => {
  it('归一化：大写 hash 转小写 / 字符串数字 / added unix / category 207→电影 / magnet 拼装', async () => {
    fake.requestImpl = async () => ({ data: APBAY_BODY, statusCode: 200 })
    const results = await searchApibay({ sourceId: 'builtin-apibay', sourceName: 'TPB 索引' }, 'kw')
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      infoHash: HEX_B,
      key: HEX_B,
      name: 'Apibay Only 2020 1080p BluRay x264',
      seeders: 11,
      leechers: 2,
      size: 999999,
      category: '电影',
      publishedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
      downloadable: true,
      sourceId: 'builtin-apibay',
    })
    expect(results[0].magnetURI).toBe(`magnet:?xt=urn:btih:${HEX_B}&dn=${encodeURIComponent('Apibay Only 2020 1080p BluRay x264')}`)
  })

  it('零结果特殊形态（"No results found" 占位条目）→ 空数组', async () => {
    fake.requestImpl = async () => ({ data: APBAY_EMPTY_BODY, statusCode: 200 })
    expect(await searchApibay({ sourceId: 's', sourceName: 'S' }, 'kw')).toEqual([])
  })

  it('默认 baseURL 为官方 apibay.org；请求走 /q.php?q=', async () => {
    fake.requestImpl = async () => ({ data: APBAY_BODY, statusCode: 200 })
    await searchApibay({ sourceId: 's', sourceName: 'S' }, 'kw')
    expect(fake.lastUrl).toBe(`${APIBAY_DEFAULT_BASE_URL}/q.php?q=kw`)
  })

  it('非 JSON 数组 → parse 错误', async () => {
    fake.requestImpl = async () => ({ data: '<html>down</html>', statusCode: 200 })
    await expect(searchApibay({ sourceId: 's', sourceName: 'S' }, 'kw'))
      .rejects.toThrow(expect.objectContaining({ kind: 'parse' }))
  })

  it('apibay imdb 字段 → imdbId（空串拒绝）', async () => {
    fake.requestImpl = async () => ({
      data: [
        { name: 'a', info_hash: HEX_A, imdb: 'tt0816692' },
        { name: 'b', info_hash: HEX_B, imdb: '' },
      ],
      statusCode: 200,
    })
    const results = await searchApibay({ sourceId: 's', sourceName: 'S' }, 'kw')
    expect(results[0].imdbId).toBe('tt0816692')
    expect(results[1].imdbId).toBeUndefined()
  })

  it('data 为 JSON 字符串（代理链形态）时手动解析兜底（2026-09-27 真实 smoke 发现）', async () => {
    fake.requestImpl = async () => ({ data: JSON.stringify(APBAY_BODY), statusCode: 200 })
    const results = await searchApibay({ sourceId: 's', sourceName: 'S' }, 'kw')
    expect(results).toHaveLength(1)
    expect(results[0].infoHash).toBe(HEX_B)
  })

  it('category 为 number 形态（防御，实测全为字符串）→ 映射一致', async () => {
    fake.requestImpl = async () => ({
      data: [{ name: 'n', info_hash: HEX_B, seeders: '1', category: 208 }],
      statusCode: 200,
    })
    const [r] = await searchApibay({ sourceId: 's', sourceName: 'S' }, 'kw')
    expect(r.category).toBe('剧集') // 208 → HD TV shows
  })

  it('畸形条目（info_hash 缺失/非法）丢弃不崩溃', async () => {
    fake.requestImpl = async () => ({
      data: [{ name: 'no hash' }, { name: 'bad hash', info_hash: 'short' }, APBAY_BODY[0]],
      statusCode: 200,
    })
    const results = await searchApibay({ sourceId: 's', sourceName: 'S' }, 'kw')
    expect(results).toHaveLength(1)
  })
})

// ─────────────────────────── 内置聚合（pansou） ───────────────────────────

describe('extractMagnetDn', () => {
  it('提取并解码 dn（%20 / + / 中文）', () => {
    expect(extractMagnetDn('magnet:?xt=urn:btih:xx&dn=Movie%202026')).toBe('Movie 2026')
    expect(extractMagnetDn('magnet:?dn=%E7%94%B5%E5%BD%B1&tr=x')).toBe('电影')
    expect(extractMagnetDn('magnet:?xt=urn:btih:xx')).toBeUndefined()
    expect(extractMagnetDn('magnet:?dn=%E7%94')).toBeUndefined() // UTF-8 截断字节 → decode 失败安全返回
  })
})

describe('searchPansou（内置聚合默认源）', () => {
  it('磁力链接归一化：dn 提取名 / workTitle 优先 / datetime 透传 / 非磁力过滤', async () => {
    fake.requestImpl = async () => ({ data: PANSOU_MAGNET_BODY, statusCode: 200 })
    const results = await searchPansou(
      { baseURL: 'http://127.0.0.1:28888', sourceId: 'builtin-pansou', sourceName: '内置聚合' },
      'kw',
    )
    // 只剩两条 magnetic（quark 过滤）
    expect(results).toHaveLength(2)
    expect(results[0]).toMatchObject({
      infoHash: HEX_A,
      magnetURI: `magnet:?xt=urn:btih:${HEX_A}&dn=Movie.2026.1080p`,
      name: 'Movie.2026.1080p', // dn 优先于 item.title
      publishedAt: '2026-09-01 08:00',
      downloadable: true,
      sourceId: 'builtin-pansou',
    })
    // 非法 infohash：保留条目（magnet 仍可交主进程校验），key 退化
    expect(results[1].infoHash).toBeUndefined()
    expect(results[1].key).toBe('builtin-pansou|magnet:?xt=urn:btih:nothexnotb32not40')
    expect(results[1].name).toBe('频道消息标题')
  })

  it('workTitle 优先于 dn 与消息标题', async () => {
    fake.requestImpl = async () => ({
      data: {
        code: 0,
        message: 'success',
        data: {
          total: 1,
          results: [
            {
              title: '频道消息标题',
              links: [
                { type: 'magnetic', work_title: '第二部 4K', url: `magnet:?xt=urn:btih:${HEX_A}&dn=dn名` },
              ],
            },
          ],
        },
      },
      statusCode: 200,
    })
    const [r] = await searchPansou({ baseURL: 'http://127.0.0.1:28888', sourceId: 's', sourceName: 'S' }, 'kw')
    expect(r.name).toBe('第二部 4K')
  })

  it('panSearch 的 PanError kind 透传（不折叠成 network）', async () => {
    // 服务开鉴权且 token 缺失 → PanError(kind: 'auth')
    fake.requestImpl = async () => ({ data: { error: '未授权', code: 'AUTH_REQUIRED' }, statusCode: 401 })
    await expect(searchPansou({ baseURL: 'http://127.0.0.1:28888', sourceId: 's', sourceName: 'S' }, 'kw'))
      .rejects.toThrow(expect.objectContaining({ kind: 'auth' }))
  })

  it('请求走 pansou /api/search（POST，带 magnetic 过滤）', async () => {
    fake.requestImpl = async () => ({ data: PANSOU_MAGNET_BODY, statusCode: 200 })
    await searchPansou({ baseURL: 'http://127.0.0.1:28888', sourceId: 's', sourceName: 'S' }, 'kw')
    expect(fake.lastUrl).toContain('/api/search')
  })

  it('服务未就绪（baseURL 空）→ config 错误', async () => {
    await expect(searchPansou({ baseURL: '', sourceId: 's', sourceName: 'S' }, 'kw'))
      .rejects.toThrow(expect.objectContaining({ kind: 'config' }))
  })
})

// ─────────────────────────── 多源聚合 ───────────────────────────

describe('mergeSearchResults', () => {
  const a: TorrentSearchResult = {
    key: HEX_A, name: '同一种子', sourceId: 's1', sourceName: '源A', infoHash: HEX_A,
    seeders: 10, size: 100, downloadable: true,
  }
  const mk = (over: Partial<TorrentSearchResult>): TorrentSearchResult => ({ ...a, ...over })

  it('同 infohash 跨源去重：来源合并、seeders 取大、字段补齐', () => {
    const merged = mergeSearchResults([mk({})], [mk({ sourceId: 's2', sourceName: '源B', seeders: 30, publishedAt: '2026-09-01 10:00' })])
    expect(merged).toHaveLength(1)
    expect(merged[0].sourceName).toBe('源A + 源B')
    expect(merged[0].seeders).toBe(30)
    expect(merged[0].publishedAt).toBe('2026-09-01 10:00')
  })

  it('无 infohash 的 key 不跨源合并；新 key 追加在尾部', () => {
    const b = { key: 's1|x', name: 'b', sourceId: 's1', sourceName: '源A', downloadable: false }
    const c = { key: 's2|x', name: 'b', sourceId: 's2', sourceName: '源B', downloadable: false }
    const merged = mergeSearchResults([b], [c, mk({ sourceId: 's2', sourceName: '源B' })])
    expect(merged.map(r => r.key)).toEqual(['s1|x', 's2|x', HEX_A])
  })

  it('seeders 缺失（未知）不臆造数值', () => {
    const merged = mergeSearchResults([mk({ seeders: undefined })], [mk({ sourceId: 's2', sourceName: '源B', seeders: undefined })])
    expect(merged[0].seeders).toBeUndefined()
  })
})

describe('searchSource（协议分发）', () => {
  it('torznab 走端点、torrents-csv 走 /service/search', async () => {
    fake.requestImpl = async (opts) => {
      if (String(opts.url).includes('/service/search')) return { data: CSV_BODY, statusCode: 200 }
      return { data: TORZNAB_FEED, statusCode: 200 }
    }
    const csv = await searchSource({ id: 's1', name: 'A', kind: 'torrents-csv', baseURL: 'http://tc.local' }, 'kw')
    expect(csv).toHaveLength(2)
    const tor = await searchSource({ id: 's2', name: 'B', kind: 'torznab', baseURL: 'http://bm.local/torznab/api' }, 'kw')
    expect(tor).toHaveLength(4)
  })
})

// ─────────────────────────── store / composable ───────────────────────────

describe('useTorrentSearchStore', () => {
  it('内置源默认开启（apibay 排最前），关闭后 hasAnySource 随 sources 变化', () => {
    const store = useTorrentSearchStore()
    expect(store.builtinPansouEnabled).toBe(true)
    expect(store.builtinApibayEnabled).toBe(true)
    expect(store.hasAnySource).toBe(true)
    expect(store.enabledTargets.map(t => t.id)).toEqual(['builtin-apibay', 'builtin-pansou'])

    store.builtinPansouEnabled = false
    store.builtinApibayEnabled = false
    expect(store.hasAnySource).toBe(false)
    expect(store.enabledTargets).toHaveLength(0)

    store.addSource({ name: 'x', kind: 'torznab', baseURL: 'http://x/api' })
    expect(store.hasAnySource).toBe(true)
    expect(store.enabledTargets).toHaveLength(1)
  })

  it('CRUD：新增生成 id、更新保 id、启停、删除', () => {
    const store = useTorrentSearchStore()
    const src = store.addSource({ name: ' bm ', kind: 'torznab', baseURL: 'http://bm.local/torznab/api', apiKey: ' k ' })
    expect(src.id).toBeTruthy()
    expect(src.name).toBe('bm')
    expect(src.apiKey).toBe('k')
    expect(store.enabledSources).toHaveLength(1)

    store.toggleSource(src.id)
    expect(store.enabledSources).toHaveLength(0)
    store.toggleSource(src.id, true)
    expect(store.enabledSources).toHaveLength(1)

    store.updateSource(src.id, { name: '改名' })
    expect(store.sources[0].name).toBe('改名')
    expect(store.sources[0].id).toBe(src.id)

    store.removeSource(src.id)
    expect(store.isConfigured).toBe(false)
  })

  it('历史上限与去重', () => {
    const store = useTorrentSearchStore()
    for (let i = 0; i < TORRENT_SEARCH_MAX_HISTORY + 3; i++) store.addHistory(`kw-${i}`)
    store.addHistory('kw-0')
    expect(store.searchHistory).toHaveLength(TORRENT_SEARCH_MAX_HISTORY)
    expect(store.searchHistory[0]).toBe('kw-0')
  })
})

describe('useTorrentSearch（多源编排）', () => {
  function seedSources() {
    const store = useTorrentSearchStore()
    const a = store.addSource({ name: '源A', kind: 'torznab', baseURL: 'http://bm.local/torznab/api' })
    const b = store.addSource({ name: '源B', kind: 'torrents-csv', baseURL: 'http://tc.local' })
    return { a, b }
  }

  function routeRequest(urls: string[]) {
    fake.requestImpl = async (opts) => {
      const url = String(opts.url)
      urls.push(url)
      if (url.includes('/api/search')) return { data: PANSOU_MAGNET_BODY, statusCode: 200 }
      if (url.includes('/service/search')) return { data: CSV_BODY, statusCode: 200 }
      if (url.includes('apibay.org')) return { data: APBAY_BODY, statusCode: 200 }
      return { data: TORZNAB_FEED, statusCode: 200 }
    }
  }

  it('内置源默认参与搜索（apibay + pansou，无需任何配置）', async () => {
    usePanStore().setConfig({ baseURL: 'http://127.0.0.1:28888' })
    const urls: string[] = []
    routeRequest(urls)
    const u = useTorrentSearch()
    await u.search('kw')

    expect(u.error.value).toBeNull()
    // apibay 1 条 + pansou 磁力 2 条
    expect(u.results.value).toHaveLength(3)
    expect(u.sourceStates.value['builtin-apibay'].status).toBe('done')
    expect(u.sourceStates.value['builtin-pansou'].status).toBe('done')
    expect(urls.some(url => url.includes('apibay.org'))).toBe(true)
    expect(urls.some(url => url.includes('/api/search'))).toBe(true)
  })

  it('内置源关闭后不请求 pansou，只剩自建源', async () => {
    usePanStore().setConfig({ baseURL: 'http://127.0.0.1:28888' })
    const store = useTorrentSearchStore()
    store.builtinPansouEnabled = false
    seedSources()
    const urls: string[] = []
    routeRequest(urls)
    const u = useTorrentSearch()
    await u.search('kw')

    expect(urls.some(url => url.includes('/api/search'))).toBe(false)
    expect(u.sourceStates.value['builtin-pansou']).toBeUndefined()
    // apibay 不受影响仍参与
    expect(u.sourceStates.value['builtin-apibay'].status).toBe('done')
  })

  it('相关性排序：命中关键词 token 的结果排前，pansou 沾边结果沉底', async () => {
    usePanStore().setConfig({ baseURL: 'http://127.0.0.1:28888' })
    // pansou 返回的磁力 dn 全英文无关（"Unrelated.TG.Magnet"），但消息标题含「星际穿越」；
    // 搜索词中文 → pansou 沾边（仅 contextTitle 命中），apibay 关闭、torznab 无关
    useTorrentSearchStore().builtinApibayEnabled = false
    fake.requestImpl = async (opts) => {
      const url = String(opts.url)
      if (url.includes('/api/search')) {
        return {
          data: {
            code: 0, message: 'success',
            data: {
              total: 2,
              results: [
                { title: '星际穿越 合集', links: [{ type: 'magnetic', url: `magnet:?xt=urn:btih:${HEX_A}&dn=Interstellar.Collection` }] },
                { title: '无关消息', links: [{ type: 'magnetic', url: `magnet:?xt=urn:btih:${HEX_B}&dn=Unrelated.Thing` }] },
              ],
            },
          },
          statusCode: 200,
        }
      }
      if (url.includes('/service/search')) return { data: { torrents: [] }, statusCode: 200 }
      return { data: TORZNAB_FEED, statusCode: 200 }
    }
    const u = useTorrentSearch()
    await u.search('星际穿越')
    // 唯一命中关键词的结果（contextTitle 含「星际穿越」）排第一；无关结果全部靠后
    expect(u.results.value[0].infoHash).toBe(HEX_A)
    const idxB = u.results.value.findIndex(r => r.infoHash === HEX_B)
    expect(idxB).toBeGreaterThan(0)
  })

  it('内置源重试后结果仍按相关性排序（回归：先到先得追加不得沉底相关结果）', async () => {
    // 首轮 pansou 服务未就绪 → 只有 apibay/torznab 无关结果
    usePanStore().setConfig({ baseURL: '' })
    fake.requestImpl = async (opts) => {
      const url = String(opts.url)
      if (url.includes('apibay.org')) return { data: APBAY_BODY, statusCode: 200 }
      if (url.includes('/api/search')) {
        return {
          data: {
            code: 0, message: 'success',
            data: {
              total: 1,
              results: [
                { title: '星际穿越 合集', links: [{ type: 'magnetic', url: `magnet:?xt=urn:btih:${HEX_A}&dn=Interstellar.Collection` }] },
              ],
            },
          },
          statusCode: 200,
        }
      }
      if (url.includes('/service/search')) return { data: { torrents: [] }, statusCode: 200 }
      return { data: TORZNAB_FEED, statusCode: 200 }
    }
    const u = useTorrentSearch()
    await u.search('星际穿越')
    expect(u.sourceStates.value['builtin-pansou'].status).toBe('error')

    // 重试 pansou：相关结果（contextTitle 命中）追加在列表尾部，收尾排序必须提到最前
    usePanStore().setConfig({ baseURL: 'http://127.0.0.1:28888' })
    await u.retrySource('builtin-pansou')
    expect(u.sourceStates.value['builtin-pansou'].status).toBe('done')
    expect(u.results.value[0].infoHash).toBe(HEX_A) // contextTitle 含「星际穿越」
    expect(u.results.value[0].sourceName).toContain('内置聚合')
  })

  it('apibay 内置源关闭后不发请求（对称用例）', async () => {
    usePanStore().setConfig({ baseURL: 'http://127.0.0.1:28888' })
    useTorrentSearchStore().builtinApibayEnabled = false
    const urls: string[] = []
    routeRequest(urls)
    const u = useTorrentSearch()
    await u.search('kw')

    expect(urls.some(url => url.includes('apibay.org'))).toBe(false)
    expect(u.sourceStates.value['builtin-apibay']).toBeUndefined()
  })

  it('apibay 与自建 torznab 命中同 infohash：去重合并（apibay 是最常撞车源）', async () => {
    usePanStore().setConfig({ baseURL: 'http://127.0.0.1:28888' })
    seedSources()
    fake.requestImpl = async (opts) => {
      const url = String(opts.url)
      if (url.includes('apibay.org')) {
        return { data: [{ name: 'Apibay Same', info_hash: HEX_A.toUpperCase(), seeders: '99' }], statusCode: 200 }
      }
      if (url.includes('/api/search')) return { data: PANSOU_MAGNET_BODY, statusCode: 200 }
      if (url.includes('/service/search')) return { data: { torrents: [] }, statusCode: 200 }
      return { data: TORZNAB_FEED, statusCode: 200 }
    }
    const u = useTorrentSearch()
    await u.search('kw')

    const same = u.results.value.filter(r => r.infoHash === HEX_A)
    expect(same).toHaveLength(1)
    expect(same[0].sourceName).toContain('TPB 索引')
    expect(same[0].sourceName).toContain('源A')
    expect(same[0].seeders).toBe(99) // 取大：apibay 99 > torznab 42
  })

  it('搜索结束后结果按 seeders 降序（未知沉底）', async () => {
    usePanStore().setConfig({ baseURL: 'http://127.0.0.1:28888' })
    fake.requestImpl = async (opts) => {
      const url = String(opts.url)
      if (url.includes('apibay.org')) {
        return {
          data: [
            { name: 'low', info_hash: HEX_ZERO, seeders: '3' },
            { name: 'mid', info_hash: HEX_B, seeders: '20' },
          ],
          statusCode: 200,
        }
      }
      if (url.includes('/api/search')) return { data: PANSOU_MAGNET_BODY, statusCode: 200 }
      return { data: TORZNAB_FEED, statusCode: 200 }
    }
    const u = useTorrentSearch()
    await u.search('kw')
    // pansou 两条无 seeders 沉底；apibay mid(20) 在 low(3) 前；torznab item1(42) 居首
    const seeds = u.results.value.map(r => r.seeders ?? -1)
    expect([...seeds].sort((a, b) => b - a)).toEqual(seeds)
  })

  it('内置 + 自建命中同 infohash：去重合并、seeders 取大', async () => {
    usePanStore().setConfig({ baseURL: 'http://127.0.0.1:28888' })
    seedSources()
    fake.requestImpl = async (opts) => {
      const url = String(opts.url)
      if (url.includes('/api/search')) return { data: PANSOU_MAGNET_BODY, statusCode: 200 }
      if (url.includes('/service/search')) return { data: CSV_BODY, statusCode: 200 }
      return { data: TORZNAB_FEED, statusCode: 200 }
    }
    const u = useTorrentSearch()
    await u.search('kw')

    // HEX_A 同时出现在 pansou 与 torznab feed 的 item1
    const same = u.results.value.filter(r => r.infoHash === HEX_A)
    expect(same).toHaveLength(1)
    expect(same[0].sourceName).toContain('内置聚合')
    expect(same[0].sourceName).toContain('源A')
    expect(same[0].seeders).toBe(42) // pansou 无 seeders，torznab 42 取大保留
  })

  it('多源并发：单源失败不拖垮整页，结果合并、历史落档', async () => {
    const { a, b } = seedSources()
    fake.requestImpl = async (opts) => {
      if (String(opts.url).includes('/service/search')) return Promise.reject(new Error('ECONNREFUSED'))
      return { data: TORZNAB_FEED, statusCode: 200 }
    }
    const u = useTorrentSearch()
    await u.search('kw')

    expect(u.error.value).toBeNull()
    expect(u.loading.value).toBe(false)
    expect(u.results.value).toHaveLength(4)
    expect(u.sourceStates.value[a.id].status).toBe('done')
    expect(u.sourceStates.value[b.id].status).toBe('error')
    expect(u.sourceStates.value[b.id].kind).toBe('network')
    expect(useTorrentSearchStore().searchHistory).toEqual(['kw'])
  })

  it('同 infohash 跨源命中合并为一条（来源徽标合并）', async () => {
    seedSources()
    fake.requestImpl = async (opts) => {
      if (String(opts.url).includes('/service/search')) {
        return { data: { torrents: [{ infohash: HEX_A, name: '同一种子', seeders: 3 }] }, statusCode: 200 }
      }
      return { data: TORZNAB_FEED, statusCode: 200 }
    }
    const u = useTorrentSearch()
    await u.search('kw')
    const same = u.results.value.filter(r => r.infoHash === HEX_A)
    expect(same).toHaveLength(1)
    expect(same[0].sourceName).toContain('源A')
    expect(same[0].sourceName).toContain('源B')
    expect(same[0].seeders).toBe(42) // 取大
  })

  it('无任何可用源（内置全关 + 未配自建）→ config 错误，不发请求', async () => {
    const store = useTorrentSearchStore()
    store.builtinPansouEnabled = false
    store.builtinApibayEnabled = false
    const u = useTorrentSearch()
    await u.search('kw')
    expect(u.error.value?.kind).toBe('config')
    expect(u.results.value).toHaveLength(0)
    expect(fake.lastUrl).toBe('')
  })

  it('内置源开启但服务未就绪：错误落在内置源 chip（不阻塞其他源）', async () => {
    // panStore 不配置 baseURL → searchPansou 抛 config
    const { a } = seedSources()
    const urls: string[] = []
    routeRequest(urls)
    const u = useTorrentSearch()
    await u.search('kw')
    expect(u.sourceStates.value['builtin-pansou'].status).toBe('error')
    expect(u.sourceStates.value['builtin-pansou'].kind).toBe('config')
    // 自建源照常完成
    expect(u.sourceStates.value[a.id].status).toBe('done')
  })

  it('内置源失败后可单源重试（服务就绪后恢复）', async () => {
    usePanStore().setConfig({ baseURL: '' }) // 首轮服务未就绪
    const urls: string[] = []
    routeRequest(urls)
    const u = useTorrentSearch()
    await u.search('kw')
    expect(u.sourceStates.value['builtin-pansou'].status).toBe('error')

    usePanStore().setConfig({ baseURL: 'http://127.0.0.1:28888' })
    await u.retrySource('builtin-pansou')
    expect(u.sourceStates.value['builtin-pansou'].status).toBe('done')
    expect(u.results.value.length).toBeGreaterThan(0)
  })

  it('内置源已关闭时重试其 id 不发请求', async () => {
    usePanStore().setConfig({ baseURL: 'http://127.0.0.1:28888' })
    const store = useTorrentSearchStore()
    store.builtinPansouEnabled = false
    const urls: string[] = []
    routeRequest(urls)
    const u = useTorrentSearch()
    await u.search('kw')
    const panCallCount = urls.filter(url => url.includes('/api/search')).length
    await u.retrySource('builtin-pansou')
    expect(urls.filter(url => url.includes('/api/search')).length).toBe(panCallCount)
  })

  it('并发重试：同源在途守卫（pending 中第二次重试直接返回，不发请求）', async () => {
    usePanStore().setConfig({ baseURL: 'http://127.0.0.1:28888' })
    const { a } = seedSources()
    let torznabCalls = 0
    fake.requestImpl = async (opts) => {
      const url = String(opts.url)
      if (url.includes('/api/search')) return { data: PANSOU_MAGNET_BODY, statusCode: 200 }
      if (url.includes('/service/search')) return { data: CSV_BODY, statusCode: 200 }
      torznabCalls++
      return { data: TORZNAB_FEED, statusCode: 200 }
    }
    const u = useTorrentSearch()
    await u.search('kw')
    // 手工把 a 置为 pending 模拟"在途"（真实场景：请求未返回期间用户又点重试）
    u.sourceStates.value = { ...u.sourceStates.value, [a.id]: { status: 'pending', count: 0 } }
    const calls = torznabCalls
    await u.retrySource(a.id)
    // 守卫生效：不递增 seq、不发第二次请求、不扰动在途状态
    expect(torznabCalls).toBe(calls)
    expect(u.sourceStates.value[a.id].status).toBe('pending')
  })

  it('空关键词 clear，失败源可单源重试', async () => {
    const { a, b } = seedSources()
    let csvDown = true
    fake.requestImpl = async (opts) => {
      if (String(opts.url).includes('/service/search')) {
        if (csvDown) throw new Error('down')
        return { data: CSV_BODY, statusCode: 200 }
      }
      return { data: TORZNAB_FEED, statusCode: 200 }
    }
    const u = useTorrentSearch()
    await u.search('kw')
    expect(u.sourceStates.value[b.id].status).toBe('error')

    csvDown = false
    await u.retrySource(b.id)
    expect(u.sourceStates.value[b.id].status).toBe('done')
    expect(u.results.value.length).toBeGreaterThan(0)
    // 重试不污染正常源状态
    expect(u.sourceStates.value[a.id].status).toBe('done')

    await u.search('  ')
    expect(u.lastKw.value).toBe('')
  })
})

// ─────────────────────────── 隐私红线 ───────────────────────────

// ─────────────────────────── 相关性分组与增强门控 ───────────────────────────

describe('splitTorrentResultsByRelevance', () => {
  const mk = (name: string, contextTitle?: string): TorrentSearchResult => ({
    key: name, name, sourceId: 's', sourceName: 'S', contextTitle, downloadable: true,
  })

  it('≥1 token 命中进 related，零命中进 weak', () => {
    const { related, weak } = splitTorrentResultsByRelevance(
      [mk('Interstellar.2014.1080p'), mk('Unrelated.Thing.2020', '无关消息'), mk('Random', '提到星际穿越的消息')],
      '星际穿越',
    )
    // 相关：contextTitle 含「星际穿越」；英文 release 名与中文关键词零文本交集 → weak
    expect(related.map(r => r.name)).toEqual(['Random'])
    expect(weak.map(r => r.name)).toEqual(['Interstellar.2014.1080p', 'Unrelated.Thing.2020'])
  })

  it('多 token 关键词：部分命中也算 related（展示门槛 ≥1）', () => {
    const { related } = splitTorrentResultsByRelevance([mk('2014.Best.Of')], 'interstellar 2014')
    expect(related).toHaveLength(1)
  })

  it('related 为空时诚实折叠（全部进 weak——上游「无匹配兜底」垃圾不再铺成主列表）', () => {
    const { related, weak } = splitTorrentResultsByRelevance([mk('Foo'), mk('Bar')], '星际穿越')
    expect(related).toHaveLength(0)
    expect(weak).toHaveLength(2)
  })

  it('纯符号关键词（无可分词）不过滤', () => {
    const { related, weak } = splitTorrentResultsByRelevance([mk('###'), mk('***')], '!!!')
    expect(related).toHaveLength(2)
    expect(weak).toHaveLength(0)
  })
})

describe('shouldEnrichResult（TMDB 增强门控，比展示门槛更严）', () => {
  const mk = (name: string, imdbId?: string): TorrentSearchResult => ({
    key: name, name, sourceId: 's', sourceName: 'S', imdbId, downloadable: true,
  })

  it('全 token 命中才增强（部分命中不给海报，防无关种被模糊匹配出正规海报）', () => {
    expect(shouldEnrichResult(mk('Interstellar.2014.1080p'), 'interstellar 2014')).toBe(true)
    expect(shouldEnrichResult(mk('2014.Best.Of'), 'interstellar 2014')).toBe(false)
  })

  it('单 token（中文片名）命中即增强', () => {
    expect(shouldEnrichResult(mk(' totally unrelated '), '星际穿越')).toBe(false)
    expect(shouldEnrichResult(mk('合集 提到星际穿越'), '星际穿越')).toBe(true)
  })

  it('带 imdbId 且 ≥1 token 命中：精确查找不受模糊误导，放宽到部分命中', () => {
    expect(shouldEnrichResult(mk('Interstellar.OST', 'tt0816692'), 'interstellar 2014')).toBe(true)
    expect(shouldEnrichResult(mk('Totally.Unrelated', 'tt0816692'), 'interstellar 2014')).toBe(false)
  })
})

describe('tmdbHitMatchesRelease（TMDB 搜索命中的文本关联校验）', () => {
  it('中英双向：zh 标题 vs 双语 release 名 / 原始标题包含 release 名', () => {
    expect(tmdbHitMatchesRelease({ title: '星际穿越', originalTitle: 'Interstellar' }, { title: 'Interstellar' })).toBe(true)
    expect(tmdbHitMatchesRelease({ title: '星际穿越', originalTitle: 'Interstellar' }, { title: '星际穿越 Interstellar' })).toBe(true)
    expect(tmdbHitMatchesRelease({ title: '星际穿越', originalTitle: 'Interstellar' }, { title: 'Interstellar Collection' })).toBe(true)
  })
  it('不关联的命中拒绝（模糊匹配的「最近似」条目不配海报）', () => {
    expect(tmdbHitMatchesRelease({ title: '2012', originalTitle: '2012' }, { title: '2014 合集' })).toBe(false)
    expect(tmdbHitMatchesRelease({ title: '', originalTitle: '' }, { title: 'Interstellar' })).toBe(false)
  })
})

describe('隐私红线', () => {
  it('useSync 不得引入 torrent-search（同步引擎不触碰磁力域，域编排归 domains.ts）', () => {
    const source = readFileSync(new URL('../../sync/useSync.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/torrent-search/)
  })
  it('同步快照含 sources、永不含 searchHistory（源配置已进同步域，历史仍仅本机）', () => {
    const source = readFileSync(new URL('../../sync/domains.ts', import.meta.url), 'utf8')
    expect(source).toContain("name: 'torrent-search'")
    expect(source).toContain("listField: 'sources'")
    expect(source).not.toMatch(/listField:\s*'searchHistory'/)
  })
})
