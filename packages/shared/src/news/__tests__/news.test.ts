// packages/shared/src/news/__tests__/news.test.ts
// 单测：60s 信封解析（weibo 裸数组 / 60s 日报对象形态）/ 热榜 item 归一化（hot_value_desc /
// cover / detail 截断）/ RSS 2.0 与 Atom 归一化（真实源 fixtures 落档，2026-09-27 curl）/
// HTML 反爬页识别 / URL 安全 / store CRUD / composable 节流·竞态·错误分类 / useSync 隐私红线。
// fixtures 均为真实上游响应裁剪版（每源 3 条，保结构）。
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../core'
import { setPlatformHttp } from '../../core'
import {
  NEWS_60S_DEFAULT_BASE, NewsClientError, extractFirstImage, fetchFeed, fetchHotlist,
  formatHotValue, normalizeHotlistItem, normalizeNewsBaseUrl, parseFeed, parseHotlist, stripHtml,
} from '../client'
import { useNews } from '../composables/useNews'
import { DEFAULT_HOTLIST_BASE_URL, useNewsStore } from '../stores/news'

// ─────────────────────────── 夹具装载 ───────────────────────────

function fixture(path: string): string {
  return readFileSync(new URL(`./fixtures/${path}`, import.meta.url), 'utf8')
}
function fixtureJson(path: string): unknown {
  return JSON.parse(fixture(path))
}

class FakeHttpClient implements HttpClient {
  requestImpl: (options: HttpRequestOptions) => Promise<HttpResponse<any>> = async () => ({ data: {}, statusCode: 200 })
  lastUrl = ''
  calls: string[] = []

  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    this.calls.push(options.url)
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
  fake.calls = []
})

// ─────────────────────────── URL 规范化 ───────────────────────────

describe('normalizeNewsBaseUrl', () => {
  it('补 http 协议、去尾斜杠', () => {
    expect(normalizeNewsBaseUrl('60s.viki.moe')).toBe('http://60s.viki.moe')
    expect(normalizeNewsBaseUrl('https://60s.example.com/')).toBe('https://60s.example.com')
    expect(normalizeNewsBaseUrl(' http://127.0.0.1:4399 ')).toBe('http://127.0.0.1:4399')
  })

  it('空地址 / 非 http 协议拒绝（kind: config）', () => {
    expect(() => normalizeNewsBaseUrl('  ')).toThrow(NewsClientError)
    expect(() => normalizeNewsBaseUrl('ftp://x')).toThrow(expect.objectContaining({ kind: 'config' }))
  })
})

// ─────────────────────────── 60s 热榜解析 ───────────────────────────

describe('parseHotlist（真实 fixtures）', () => {
  it('weibo：data 裸数组形态；s.weibo.com 登录墙链接改写为免登录话题搜索', () => {
    const { items } = parseHotlist('weibo', fixtureJson('hotlist-weibo.json'), '微博热搜')
    expect(items.length).toBe(3)
    expect(items[0].sourceKind).toBe('hotlist')
    expect(items[0].channelId).toBe('weibo')
    expect(items[0].sourceName).toBe('微博热搜')
    expect(items[0].hotValue).toBeTypeOf('number')
    // s.weibo.com 实测 302 到 passport 登录墙 → 改写为必应话题搜索（query = 条目标题）
    expect(items[0].url).toMatch(/^https:\/\/www\.bing\.com\/search\?q=/)
    expect(decodeURIComponent(items[0].url!)).toContain(items[0].title)
    expect(items[0].key.startsWith('weibo:')).toBe(true)
  })

  it('weibo：非 s.weibo.com 形态的直链原样保留（上游将来换直链不受影响）', () => {
    const { items } = parseHotlist('weibo', {
      code: 200,
      data: [{ title: '直链条目', link: 'https://weibo.com/ttarticle/p/show?id=x', hot_value: 5 }],
    }, '微博热搜')
    expect(items[0].url).toBe('https://weibo.com/ttarticle/p/show?id=x')
  })

  it('douyin：非 /search/ 形态的直链原样保留（只改写登录墙的搜索形态）', () => {
    const { items } = parseHotlist('douyin', {
      code: 200,
      data: [{ title: '视频直链', link: 'https://www.douyin.com/video/741xxx', cover: 'https://p.example/c.jpg', hot_value: 9 }],
    }, '抖音热点')
    expect(items[0].url).toBe('https://www.douyin.com/video/741xxx')
  })

  it('douyin：event_time → publishedAt（头条无对应字段不臆造）', () => {
    const douyin = parseHotlist('douyin', fixtureJson('hotlist-douyin.json'), '抖音热点')
    expect(douyin.items[0].publishedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    const toutiao = parseHotlist('toutiao', fixtureJson('hotlist-toutiao.json'), '头条热榜')
    expect(toutiao.items[0].publishedAt).toBeUndefined()
  })

  it('同榜单重复 title / 同 feed 重复 link：parse 层按 key 去重保首条', () => {
    const { items } = parseHotlist('weibo', {
      code: 200,
      data: [
        { title: '同一话题', link: 'https://s.weibo.com/weibo?q=x', hot_value: 10 },
        { title: '同一话题', link: 'https://s.weibo.com/weibo?q=x', hot_value: 20 },
      ],
    }, '微博热搜')
    expect(items).toHaveLength(1)
    expect(items[0].hotValue).toBe(10) // 保首条

    const rss = parseFeed(
      `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
       <item><title>A</title><link>https://a.example/1</link></item>
       <item><title>A 变体</title><link>https://a.example/1</link></item>
       </channel></rss>`,
      { feedId: 'x', sourceName: 'x' },
    )
    expect(rss).toHaveLength(1)
  })

  it('zhihu：hot_value_desc → hotLabel（无数值不臆造）、detail → summary 截断、cover 保留', () => {
    const { items } = parseHotlist('zhihu', fixtureJson('hotlist-zhihu.json'), '知乎热榜')
    expect(items[0].hotValue).toBeUndefined()
    expect(items[0].hotLabel).toMatch(/万热度$/)
    expect(items[0].summary!.length).toBeLessThanOrEqual(201)
    expect(items[0].summary!.endsWith('…') || items[0].summary!.length < 200).toBe(true)
    expect(items[0].cover).toMatch(/^https:\/\//)
  })

  it('douyin / toutiao：cover + hotValue 图文卡；douyin 登录墙改写、toutiao trending 直链保留', () => {
    const douyin = parseHotlist('douyin', fixtureJson('hotlist-douyin.json'), '抖音热点')
    // www.douyin.com/search 实测强制登录弹窗 → 改写为必应话题搜索
    expect(douyin.items[0].cover).toMatch(/^https:\/\//)
    expect(douyin.items[0].hotValue).toBeGreaterThan(0)
    expect(douyin.items[0].url).toMatch(/^https:\/\/www\.bing\.com\/search\?q=/)
    expect(decodeURIComponent(douyin.items[0].url!)).toContain(douyin.items[0].title)

    // www.toutiao.com/trending/<id> 实测免登录（301 仅补尾斜杠）→ 原样保留
    const toutiao = parseHotlist('toutiao', fixtureJson('hotlist-toutiao.json'), '头条热榜')
    expect(toutiao.items[0].url).toMatch(/^https:\/\/www\.toutiao\.com\/trending\//)
    expect(toutiao.items[0].cover).toMatch(/^https:\/\//)
  })

  it('60s 日报：data 对象形态，news 纯文本条目无 url，date/tip/link 挂 daily', () => {
    const { items, daily } = parseHotlist('60s', fixtureJson('hotlist-60s.json'), '60秒读懂世界')
    expect(items.length).toBe(3)
    expect(items[0].url).toBeUndefined()
    expect(items[0].cover).toBeUndefined()
    expect(items[0].title).toBeTypeOf('string')
    expect(daily!.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(daily!.tip).toBeTruthy()
    expect(daily!.link).toMatch(/^https:\/\//)
  })

  it('信封 code≠200（HTTP 200 下的业务错误）→ http 错误并带 message', () => {
    expect(() => parseHotlist('weibo', { code: 500, message: '服务器出错了' }, 'x'))
      .toThrow(expect.objectContaining({ kind: 'http' }))
  })

  it('缺信封 / data 不是数组 → parse 错误', () => {
    expect(() => parseHotlist('weibo', { foo: 1 }, 'x')).toThrow(expect.objectContaining({ kind: 'parse' }))
    expect(() => parseHotlist('weibo', { code: 200, data: { nope: 1 } }, 'x'))
      .toThrow(expect.objectContaining({ kind: 'parse' }))
  })

  it('parseHotlist 过滤空 title 条目（≥2 条空标题会产生重复列表 key）', () => {
    const { items } = parseHotlist('weibo', {
      code: 200,
      data: [{ title: '正常条目', link: 'https://x.example/1' }, { title: '' }, { hot_value: 1 }],
    }, 'x')
    expect(items).toHaveLength(1)
    expect(items[0].title).toBe('正常条目')
  })

  it('fetchHotlist：URL 拼接 / 真实信封走通 / HTTP 500 → http 错误', async () => {
    fake.requestImpl = async (opts) => {
      expect(String(opts.url)).toBe(`${NEWS_60S_DEFAULT_BASE}/v2/weibo`)
      return { data: fixtureJson('hotlist-weibo.json'), statusCode: 200 }
    }
    const { items } = await fetchHotlist('weibo', NEWS_60S_DEFAULT_BASE)
    expect(items.length).toBe(3)

    fake.requestImpl = async () => ({ data: fixtureJson('hotlist-error-500.json'), statusCode: 500 })
    await expect(fetchHotlist('weibo', NEWS_60S_DEFAULT_BASE))
      .rejects.toThrow(expect.objectContaining({ kind: 'http', statusCode: 500 }))
  })

  it('fetchHotlist：非法 baseURL → config 错误，不发请求', async () => {
    await expect(fetchHotlist('weibo', 'javascript://x')).rejects.toThrow(expect.objectContaining({ kind: 'config' }))
    expect(fake.calls).toHaveLength(0)
  })
})

describe('normalizeHotlistItem（URL 安全）', () => {
  it('javascript: 伪协议 link/cover 拒绝输出（不进 UI 渲染路径）', () => {
    const item = normalizeHotlistItem(
      { title: 'x', link: 'javascript:alert(1)', cover: 'data:image/png;base64,xx', hot_value: 3 },
      { channel: 'weibo', sourceName: '微博热搜' },
    )
    expect(item.url).toBeUndefined()
    expect(item.cover).toBeUndefined()
    expect(item.hotValue).toBe(3)
  })

  it('title 空 → 归一化原样返回（空 title 由 parseHotlist 层过滤）；hot_value_desc 非字符串忽略', () => {
    const item = normalizeHotlistItem({ title: '', hot_value_desc: 123 }, { channel: 'weibo', sourceName: 'x' })
    expect(item.title).toBe('')
    expect(item.hotLabel).toBeUndefined()
  })
})

// ─────────────────────────── RSS / Atom 解析 ───────────────────────────

describe('parseFeed（真实 fixtures）', () => {
  it('IT之家（RSS 2.0）：title / description 去 HTML 截断 / 首图提取', () => {
    const items = parseFeed(fixture('rss-ithome.xml'), { feedId: 'preset-ithome', sourceName: 'IT之家' })
    expect(items.length).toBe(3)
    const first = items[0]
    expect(first.title).toContain('OpenAI')
    expect(first.url).toMatch(/^https:\/\//)
    expect(first.summary).not.toMatch(/<[^>]*>/)
    expect(first.summary!.length).toBeLessThanOrEqual(201)
    expect(first.cover).toMatch(/^https:\/\/img\.ithome\.com\//)
    expect(first.key.startsWith('rss:preset-ithome:')).toBe(true)
    expect(first.sourceName).toBe('IT之家')
  })

  it('少数派（RSS 2.0）：pubDate RFC822 → 展示格式', () => {
    const items = parseFeed(fixture('rss-sspai.xml'), { feedId: 'preset-sspai', sourceName: '少数派' })
    expect(items[0].publishedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(items[0].summary).not.toMatch(/<a\s/)
  })

  it('爱范儿 / 极客公园（RSS 2.0）：条目完整归一', () => {
    for (const [file, id] of [['rss-ifanr.xml', 'preset-ifanr'], ['rss-geekpark.xml', 'preset-geekpark']] as const) {
      const items = parseFeed(fixture(file), { feedId: id, sourceName: id })
      expect(items.length).toBeGreaterThan(0)
      expect(items[0].url).toMatch(/^https?:\/\//)
      expect(items[0].title).toBeTruthy()
    }
  })

  it('阮一峰（Atom）：entry link 走 rel=alternate href，时间取 updated/published', () => {
    const items = parseFeed(fixture('rss-ruanyifeng.xml'), { feedId: 'preset-ruanyifeng', sourceName: '阮一峰·网络日志' })
    expect(items.length).toBeGreaterThan(0)
    expect(items[0].url).toMatch(/^http:\/\//)
    expect(items[0].publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}/)
  })

  it('HTML 反爬页（36kr 实锤形态）→ parse 错误 + 可行动文案', () => {
    const html = '<!DOCTYPE html>\n<html lang="en"><head><meta charset="UTF-8"/></head><body>challenge</body></html>'
    expect(() => parseFeed(html, { feedId: 'x', sourceName: 'x' }))
      .toThrow(expect.objectContaining({ kind: 'parse' }))
    try {
      parseFeed(html, { feedId: 'x', sourceName: 'x' })
    }
    catch (err) {
      expect((err as Error).message).toContain('网页')
    }
  })

  it('非 XML 垃圾 body / 缺 channel 与 entry → parse 错误', () => {
    expect(() => parseFeed('not xml at all {{{', { feedId: 'x', sourceName: 'x' }))
      .toThrow(expect.objectContaining({ kind: 'parse' }))
    expect(() => parseFeed('<?xml version="1.0"?><root><a>1</a></root>', { feedId: 'x', sourceName: 'x' }))
      .toThrow(expect.objectContaining({ kind: 'parse' }))
  })

  it('CDATA 标题与实体解码（&amp; 等）', () => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
      <item><title><![CDATA[标 & 题]]></title><link>https://a.example/1?a=1&amp;b=2</link>
      <description>正文 &amp; 更多</description></item></channel></rss>`
    const items = parseFeed(xml, { feedId: 'x', sourceName: 'x' })
    expect(items[0].title).toBe('标 & 题')
    expect(items[0].url).toBe('https://a.example/1?a=1&b=2')
    expect(items[0].summary).toBe('正文 & 更多')
  })

  it('无合法 http(s) 链接的条目丢弃；content:encoded 兜底摘要', () => {
    const xml = `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
      <channel><title>t</title>
      <item><title>没有链接</title><link>ftp://x</link></item>
      <item><title>有链接</title><link>https://a.example/2</link>
      <content:encoded><![CDATA[<p>来自 content 的正文</p>]]></content:encoded></item>
      </channel></rss>`
    const items = parseFeed(xml, { feedId: 'x', sourceName: 'x' })
    expect(items).toHaveLength(1)
    expect(items[0].title).toBe('有链接')
    expect(items[0].summary).toContain('来自 content 的正文')
  })
})

describe('fetchFeed', () => {
  it('走通真实 fixture；HTTP 错误 / 空内容分类正确', async () => {
    fake.requestImpl = async () => ({ data: fixture('rss-ithome.xml'), statusCode: 200 })
    const items = await fetchFeed({ id: 'preset-ithome', name: 'IT之家', url: 'https://www.ithome.com/rss' })
    expect(items.length).toBe(3)

    fake.requestImpl = async () => ({ data: 'nope', statusCode: 404 })
    await expect(fetchFeed({ id: 'x', name: 'x', url: 'https://a.example/rss' }))
      .rejects.toThrow(expect.objectContaining({ kind: 'http', statusCode: 404 }))

    fake.requestImpl = async () => ({ data: '', statusCode: 200 })
    await expect(fetchFeed({ id: 'x', name: 'x', url: 'https://a.example/rss' }))
      .rejects.toThrow(expect.objectContaining({ kind: 'parse' }))
  })

  it('空 url → config 错误，不发请求', async () => {
    await expect(fetchFeed({ id: 'x', name: 'x', url: '  ' })).rejects.toThrow(expect.objectContaining({ kind: 'config' }))
    expect(fake.calls).toHaveLength(0)
  })
})

// ─────────────────────────── 纯工具函数 ───────────────────────────

describe('纯工具函数', () => {
  it('stripHtml：去标签 / 实体 / 折叠空白 / 截断 / 数字与十六进制实体', () => {
    expect(stripHtml('<p data-vmark="1">IT之家 <strong>9 月</strong> 27 日消息</p>')).toBe('IT之家 9 月 27 日消息')
    expect(stripHtml('A &amp; B &lt;C&gt;')).toBe('A & B <C>')
    expect(stripHtml('<p>a</p>\n<p>b</p>')).toBe('a b')
    expect(stripHtml('引号&#8217;与&#x2014;破折号')).toBe('引号’与—破折号')
    expect(stripHtml('未知&oops;实体')).toBe('未知实体')
    expect(stripHtml('x'.repeat(300)).length).toBe(201)
    expect(stripHtml('x'.repeat(300)).endsWith('…')).toBe(true)
  })

  it('extractFirstImage：取第一张 http(s) 图，相对地址忽略', () => {
    expect(extractFirstImage('<p>x</p><img src="https://img.example/a.png" w="1">'))
      .toBe('https://img.example/a.png')
    expect(extractFirstImage(`<p>x</p><img src='/rel.png'>`)).toBeUndefined()
    expect(extractFirstImage('<p>no image</p>')).toBeUndefined()
  })

  it('formatHotValue：万 / 亿 humanize', () => {
    expect(formatHotValue(1233037)).toBe('123.3万')
    expect(formatHotValue(229984670)).toBe('2.3亿')
    expect(formatHotValue(999)).toBe('999')
    expect(formatHotValue(20000)).toBe('2万')
  })
})

// ─────────────────────────── store ───────────────────────────

describe('news store', () => {
  it('默认配置：60s 公共实例 + 5 预设源', () => {
    const store = useNewsStore()
    expect(store.hotlistBaseURL).toBe(DEFAULT_HOTLIST_BASE_URL)
    expect(store.feeds).toHaveLength(5)
    expect(store.feeds.every(f => f.builtIn)).toBe(true)
    expect(store.enabledChannels.map(c => c.id)).toEqual(['60s', 'weibo', 'zhihu', 'douyin', 'toutiao'])
  })

  it('setHotlistBaseURL / reset', () => {
    const store = useNewsStore()
    store.setHotlistBaseURL('http://127.0.0.1:4399')
    expect(store.hotlistBaseURL).toBe('http://127.0.0.1:4399')
    store.setHotlistBaseURL('  ')
    expect(store.hotlistBaseURL).toBe(DEFAULT_HOTLIST_BASE_URL)
    store.setHotlistBaseURL('https://my-60s.example.com')
    store.resetHotlistBaseURL()
    expect(store.hotlistBaseURL).toBe(DEFAULT_HOTLIST_BASE_URL)
  })

  it('toggleChannel 开关幂等', () => {
    const store = useNewsStore()
    store.toggleChannel('weibo')
    expect(store.enabledChannels.map(c => c.id)).not.toContain('weibo')
    store.toggleChannel('weibo')
    expect(store.enabledChannels.map(c => c.id)).toContain('weibo')
    store.toggleChannel('weibo', true)
    store.toggleChannel('weibo', true) // 重复 disable 无副作用
    expect(store.disabledChannels).toEqual(['weibo'])
  })

  it('readerMode 默认应用内阅读，切换幂等且非法值归 internal', () => {
    const store = useNewsStore()
    expect(store.readerMode).toBe('internal')
    store.setReaderMode('external')
    expect(store.readerMode).toBe('external')
    store.setReaderMode('external')
    expect(store.readerMode).toBe('external')
    store.setReaderMode('bogus' as any)
    expect(store.readerMode).toBe('internal')
  })

  it('RSS CRUD：自定义可删、预设不可删只可停用', () => {
    const store = useNewsStore()
    const feed = store.addFeed({ name: ' 我的源 ', url: ' https://feed.example/rss ' })
    expect(feed.name).toBe('我的源')
    expect(feed.url).toBe('https://feed.example/rss')
    expect(feed.builtIn).toBe(false)

    store.updateFeed(feed.id, { name: '改名' })
    expect(store.feeds.find(f => f.id === feed.id)!.name).toBe('改名')

    store.toggleFeed(feed.id)
    expect(store.enabledFeeds.some(f => f.id === feed.id)).toBe(false)

    store.removeFeed(feed.id)
    expect(store.feeds.some(f => f.id === feed.id)).toBe(false)

    const presetId = store.feeds[0].id
    store.removeFeed(presetId) // 预设删除被拒
    expect(store.feeds.some(f => f.id === presetId)).toBe(true)
    store.toggleFeed(presetId, false)
    expect(store.enabledFeeds.some(f => f.id === presetId)).toBe(false)
  })

  it('ensurePresetFeeds：误删的预设被补回，用户停用状态保留', () => {
    const store = useNewsStore()
    const presetId = store.feeds[0].id
    // 模拟历史版本数据：预设被物理移除（旧版本升级场景）
    store.feeds = store.feeds.filter(f => f.id !== presetId)
    store.ensurePresetFeeds()
    expect(store.feeds.some(f => f.id === presetId)).toBe(true)
    // 停用后重复调用不重置状态
    store.toggleFeed(presetId, false)
    store.ensurePresetFeeds()
    expect(store.feeds.find(f => f.id === presetId)!.enabled).toBe(false)
  })
})

// ─────────────────────────── composable ───────────────────────────

describe('useNews', () => {
  it('loadChannel 成功：状态 ready + items + fetchedAt', async () => {
    fake.requestImpl = async () => ({ data: fixtureJson('hotlist-weibo.json'), statusCode: 200 })
    const n = useNews()
    await n.loadChannel('weibo')
    const state = n.sourceStates['hotlist:weibo']
    expect(state.status).toBe('ready')
    expect(state.items).toHaveLength(3)
    expect(state.fetchedAt).toBeTypeOf('number')
  })

  it('节流：3 分钟内重复 load 不发请求，force 穿透', async () => {
    fake.requestImpl = async () => ({ data: fixtureJson('hotlist-weibo.json'), statusCode: 200 })
    const n = useNews()
    await n.loadChannel('weibo')
    expect(fake.calls).toHaveLength(1)
    await n.loadChannel('weibo')
    expect(fake.calls).toHaveLength(1) // 节流命中
    await n.loadChannel('weibo', { force: true })
    expect(fake.calls).toHaveLength(2) // 手动刷新穿透
  })

  it('60s 日报按日缓存：同日命中（3 分钟节流外也不重拉）、跨日失效、force 穿透', async () => {
    fake.requestImpl = async () => ({ data: fixtureJson('hotlist-60s.json'), statusCode: 200 })
    const n = useNews()
    await n.loadChannel('60s')
    expect(fake.calls).toHaveLength(1)

    // 3 分钟节流内：跳过
    await n.loadChannel('60s')
    expect(fake.calls).toHaveLength(1)

    // 节流窗外但同日：按日缓存仍命中。
    // edition 日期显式设成「今天」——fixture 落档日期会过期（本地时钟过午夜即失配），
    // 不能隐式依赖真实日期，否则测试变成时间炸弹
    n.sourceStates['hotlist:60s'].fetchedAt = Date.now() - 4 * 60_000
    n.sourceStates['hotlist:60s'].daily!.date = new Date().toLocaleDateString('en-CA')
    await n.loadChannel('60s')
    expect(fake.calls).toHaveLength(1)

    // 跨日（daily.date 失配）：重新拉取
    n.sourceStates['hotlist:60s'].daily!.date = '2000-01-01'
    await n.loadChannel('60s')
    expect(fake.calls).toHaveLength(2)

    // force 穿透按日缓存
    await n.loadChannel('60s', { force: true })
    expect(fake.calls).toHaveLength(3)
  })

  it('手动刷新失败保留已展示列表（错误条叠加显示，不白屏）', async () => {
    fake.requestImpl = async () => ({ data: fixtureJson('hotlist-weibo.json'), statusCode: 200 })
    const n = useNews()
    await n.loadChannel('weibo')
    expect(n.sourceStates['hotlist:weibo'].items).toHaveLength(3)

    fake.requestImpl = async () => { throw new Error('down') }
    await n.loadChannel('weibo', { force: true })
    expect(n.sourceStates['hotlist:weibo'].status).toBe('error')
    expect(n.sourceStates['hotlist:weibo'].items).toHaveLength(3)
  })

  it('错误分类：网络异常 → network；HTTP 500 → http；单源失败不影响其它源', async () => {
    fake.requestImpl = async (opts) => {
      if (String(opts.url).includes('/v2/weibo')) throw new Error('connection refused')
      return { data: fixtureJson('hotlist-zhihu.json'), statusCode: 200 }
    }
    const n = useNews()
    await Promise.all([n.loadChannel('weibo'), n.loadChannel('zhihu')])
    expect(n.sourceStates['hotlist:weibo'].status).toBe('error')
    expect(n.sourceStates['hotlist:weibo'].error!.kind).toBe('network')
    expect(n.sourceStates['hotlist:zhihu'].status).toBe('ready')
    expect(n.sourceStates['hotlist:zhihu'].items).toHaveLength(3)

    fake.requestImpl = async () => ({ data: {}, statusCode: 503 })
    await n.loadChannel('weibo', { force: true })
    expect(n.sourceStates['hotlist:weibo'].error!.kind).toBe('http')
  })

  it('竞态：慢的旧响应不覆盖新的（per-source 序号守卫）', async () => {
    // 两次都是 loadChannel('weibo')，channelId 恒为 'weibo'，用 fixture 内容差异判别轮次：
    // zhihu fixture（快·第二轮）有 hotLabel 无 hotValue；toutiao fixture（慢·第一轮）有 hotValue
    let resolveFirst!: (v: HttpResponse<any>) => void
    const gates: Promise<HttpResponse<any>>[] = [
      new Promise((r) => { resolveFirst = r }),
      Promise.resolve({ data: fixtureJson('hotlist-zhihu.json'), statusCode: 200 }),
    ]
    let call = 0
    fake.requestImpl = async () => gates[call++]

    const n = useNews()
    const p1 = n.loadChannel('weibo') // 慢请求（挂起）
    await n.loadChannel('weibo', { force: true }) // 快请求先落地
    resolveFirst({ data: fixtureJson('hotlist-toutiao.json'), statusCode: 200 }) // 旧响应后到
    await p1
    const items = n.sourceStates['hotlist:weibo'].items
    expect(items.length).toBe(3)
    // 是第二轮（zhihu fixture）的结果：hotValue 缺失、hotLabel 存在；
    // 若守卫失效，后到的第一轮（toutiao fixture）会带上 hotValue
    expect(items[0].hotValue).toBeUndefined()
    expect(items[0].hotLabel).toBeTruthy()
  })

  it('activate 按 key 前缀分发（hotlist: / rss:）并驱动 activeState', async () => {
    fake.requestImpl = async (opts) => {
      if (String(opts.url).includes('/v2/weibo')) return { data: fixtureJson('hotlist-weibo.json'), statusCode: 200 }
      return { data: fixture('rss-ithome.xml'), statusCode: 200 }
    }
    const n = useNews()
    n.activate('hotlist:weibo')
    await n.loadChannel('weibo') // activate 内部已加载，这里显式 await 完成
    expect(n.activeKey.value).toBe('hotlist:weibo')
    expect(n.activeState.value?.status).toBe('ready')

    n.activate('rss:preset-ithome')
    await n.loadFeed('preset-ithome')
    expect(n.activeState.value?.items[0].sourceName).toBe('IT之家')
    expect(n.activeItems.value.length).toBeGreaterThan(0)
  })

  it('loadFeed：订阅不存在 → config 错误', async () => {
    const n = useNews()
    await n.loadFeed('nonexistent')
    expect(n.sourceStates['rss:nonexistent'].error!.kind).toBe('config')
    expect(fake.calls).toHaveLength(0)
  })
})

// ─────────────────────────── 隐私红线 ───────────────────────────

describe('隐私红线', () => {
  it('useSync 不得引入 news 模块（订阅配置永不出本机）', () => {
    const source = readFileSync(new URL('../../sync/useSync.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/['"]\.\.\/news|@zplayer\/shared\/news/)
  })
})
