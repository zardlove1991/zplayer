import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authorNameMatches, extractAuthorInfoFromBaike } from './author-info'

vi.mock('../adapters/utils', async importOriginal => ({
  ...(await importOriginal<typeof import('../adapters/utils')>()),
  fetchText: vi.fn(),
}))

/**
 * 样本按 2026-10-01 实测的 360百科词条页（天蚕土豆）关键结构手写：
 * 属性引号不稳定（有的带引号有的不带）、meta description 带「词条名,」重复前缀、
 * 首图以 id="js-entry-image" 为锚点 —— 与线上样本逐字对齐。
 */
const ENTRY_HTML = `<!DOCTYPE html><html><head><title>天蚕土豆_360百科</title>
<meta charset="utf-8">
<meta name=description content="天蚕土豆,天蚕土豆（1989年12月28日-），原名李虎，出生于四川德阳，中国内地网络小说作家，以联合签约模式签约纵横小说、掌阅文学等。">
</head><body>
<div class="entry-header"><div id="baike-title"><h1><span class=title>天蚕土豆</span></h1></div></div>
<div id="card-image"><div class=img><a data-type=gallery href="/gallery/list?eid=30506658">
<img id="js-entry-image" class=pic width=270 src="https://so1.360tres.com/dr/270_500_/t01efd80fc17237db90.jpg?size=354x523" alt="天蚕土豆">
</a></div></div>
<div class="entry-basic"><div id="basic-info"><ul class=cardlist>
<li><div class="cardlist-con"><p class="cardlist-name" title="中文名">中文名</p><p class="cardlist-value" title="天蚕土豆">天蚕土豆</p></div></li>
<li><div class="cardlist-con"><p class="cardlist-name" title="别名">别名</p><p class="cardlist-value" title="李虎">李虎</p></div></li>
<li><div class="cardlist-con"><p class="cardlist-name" title="出生日期">出生日期</p><p class="cardlist-value" title="1989年12月28日">1989年12月28日</p></div></li>
</ul></div></div>
</body></html>`

describe('extractAuthorInfoFromBaike', () => {
  it('提取词条名/首图/简介/基本信息', () => {
    const info = extractAuthorInfoFromBaike(ENTRY_HTML, '天蚕土豆', 'https://baike.so.com/doc/30506658.html')
    expect(info).not.toBeNull()
    expect(info!.name).toBe('天蚕土豆')
    expect(info!.imageUrl).toBe('https://so1.360tres.com/dr/270_500_/t01efd80fc17237db90.jpg?size=354x523')
    expect(info!.description).toBe('天蚕土豆（1989年12月28日-），原名李虎，出生于四川德阳，中国内地网络小说作家，以联合签约模式签约纵横小说、掌阅文学等。')
    expect(info!.facts).toEqual([
      { label: '中文名', value: '天蚕土豆' },
      { label: '别名', value: '李虎' },
      { label: '出生日期', value: '1989年12月28日' },
    ])
    expect(info!.sourceUrl).toBe('https://baike.so.com/doc/30506658.html')
  })

  it('meta description 的词条名重复前缀被剥掉（不带逗号结尾的正文保留）', () => {
    const html = ENTRY_HTML.replace(
      'content="天蚕土豆,天蚕土豆（1989年',
      'content="天蚕土豆，天蚕土豆（1989年',
    )
    const info = extractAuthorInfoFromBaike(html, '天蚕土豆', 'x')
    expect(info!.description.startsWith('天蚕土豆（1989年')).toBe(true)
  })

  it('词条名是 <title> 兜底（h1 结构变化时）', () => {
    const html = ENTRY_HTML.replace('<span class=title>天蚕土豆</span>', '')
    const info = extractAuthorInfoFromBaike(html, '', 'x')
    expect(info!.name).toBe('天蚕土豆')
  })

  it('非词条页（无首图无简介无基本信息）返回 null', () => {
    expect(extractAuthorInfoFromBaike('<html><head><title>搜索列表</title></head><body></body></html>', '某人', 'x')).toBeNull()
    expect(extractAuthorInfoFromBaike('', '某人', 'x')).toBeNull()
  })

  it('首图缺失但简介在时仍返回（照片尽力而为）', () => {
    const html = ENTRY_HTML.replace(/<img id="js-entry-image"[^>]*>/, '')
    const info = extractAuthorInfoFromBaike(html, '天蚕土豆', 'x')
    expect(info).not.toBeNull()
    expect(info!.imageUrl).toBeUndefined()
    expect(info!.description).toContain('原名李虎')
  })

  it('首图 src 只在该 img 标签内找：前面相邻 img 的 src 不误抓', () => {
    const html = ENTRY_HTML.replace(
      '<img id="js-entry-image"',
      '<img src="https://so1.360tres.com/other-prev.jpg"><img id="js-entry-image"',
    )
    const info = extractAuthorInfoFromBaike(html, '天蚕土豆', 'x')
    expect(info!.imageUrl).toBe('https://so1.360tres.com/dr/270_500_/t01efd80fc17237db90.jpg?size=354x523')
  })

  it('src 写在 id 前的属性顺序也能取到', () => {
    const html = ENTRY_HTML.replace(
      /<img id="js-entry-image"[^>]*src="([^"]*)"/,
      '<img src="$1" id="js-entry-image"',
    )
    const info = extractAuthorInfoFromBaike(html, '天蚕土豆', 'x')
    expect(info!.imageUrl).toBe('https://so1.360tres.com/dr/270_500_/t01efd80fc17237db90.jpg?size=354x523')
  })

  it('协议相对 src（//host/img.jpg）拒绝（非完整 http URL 不当图片用）', () => {
    const html = ENTRY_HTML.replace(
      /src="(https[^"]*)"/,
      'src="//so1.360tres.com/dr/270_500_/t01efd80fc17237db90.jpg"',
    )
    const info = extractAuthorInfoFromBaike(html, '天蚕土豆', 'x')
    expect(info!.imageUrl).toBeUndefined()
  })

  it('基本信息超过 8 条截断到 8（防超长卡片）', () => {
    const li = (label: string, value: string) =>
      `<li><div class="cardlist-con"><p class="cardlist-name" title="${label}">${label}</p><p class="cardlist-value" title="${value}">${value}</p></div></li>`
    const html = ENTRY_HTML.replace(
      /<li>[\s\S]*?<\/li>/,
      Array.from({ length: 12 }, (_, i) => li(`字段${i}`, `值${i}`)).join(''),
    )
    const info = extractAuthorInfoFromBaike(html, '天蚕土豆', 'x')
    expect(info!.facts.length).toBe(8)
    expect(info!.facts[0]).toEqual({ label: '字段0', value: '值0' })
  })
})

describe('authorNameMatches', () => {
  it('包含判定，容忍空白与大小写', () => {
    expect(authorNameMatches('天蚕土豆', '天蚕土豆')).toBe(true)
    expect(authorNameMatches('天蚕土豆(合作)', '天蚕土豆')).toBe(true)
    expect(authorNameMatches('天蚕土豆 著', '天蚕土豆')).toBe(true)
    expect(authorNameMatches(' 唐家三少 ', '唐家三少')).toBe(true)
  })

  it('作者字段不含搜索名则排除（书名撞作者名的杂音被过滤）', () => {
    // 书名《天蚕土豆》但作者是别人 → 作者字段 '某人' 不含搜索名 → 排除
    expect(authorNameMatches('某人', '天蚕土豆')).toBe(false)
    expect(authorNameMatches('唐家三少', '天蚕土豆')).toBe(false)
    expect(authorNameMatches('', '天蚕土豆')).toBe(false)
    expect(authorNameMatches('佚名', '天蚕土豆')).toBe(false)
  })
})

// ─── fetchNovelAuthorInfo 缓存语义（负缓存 TTL 必须真的生效） ──────────────
// 模块级缓存 Map 按作者名键控，用例间用不同名字避免互相污染

import { fetchText } from '../adapters/utils'
import { fetchNovelAuthorInfo } from './author-info'

const mockFetchText = vi.mocked(fetchText)

describe('fetchNovelAuthorInfo caching', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    mockFetchText.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('并发与重复调用走会话 memo：fetchText 只发一次', async () => {
    mockFetchText.mockResolvedValue(ENTRY_HTML)
    const [a, b] = await Promise.all([
      fetchNovelAuthorInfo('memo作者'),
      fetchNovelAuthorInfo('memo作者'),
    ])
    const again = await fetchNovelAuthorInfo('memo作者')
    expect(a).not.toBeNull()
    expect(b).toBe(a)
    expect(again!.name).toBe('天蚕土豆')
    expect(mockFetchText).toHaveBeenCalledTimes(1)
  })

  it('失败（null）走负缓存：TTL 内不发请求，过期后重试', async () => {
    mockFetchText.mockRejectedValue(new Error('network down'))
    expect(await fetchNovelAuthorInfo('失败作者')).toBeNull()

    vi.setSystemTime(4 * 60 * 1000) // TTL 内
    expect(await fetchNovelAuthorInfo('失败作者')).toBeNull()
    expect(mockFetchText).toHaveBeenCalledTimes(1)

    vi.setSystemTime(6 * 60 * 1000) // TTL（5min）已过
    await fetchNovelAuthorInfo('失败作者')
    expect(mockFetchText).toHaveBeenCalledTimes(2)
  })

  it('验证页（qcaptcha）等可抓但无词条的响应同样走负缓存', async () => {
    mockFetchText.mockResolvedValue('<html><head><title>访问异常页面</title></head><body>qcaptcha.so.com</body></html>')
    expect(await fetchNovelAuthorInfo('验证页作者')).toBeNull()

    vi.setSystemTime(4 * 60 * 1000)
    await fetchNovelAuthorInfo('验证页作者')
    expect(mockFetchText).toHaveBeenCalledTimes(1)

    vi.setSystemTime(6 * 60 * 1000)
    await fetchNovelAuthorInfo('验证页作者')
    expect(mockFetchText).toHaveBeenCalledTimes(2)
  })

  it('成功结果不随时间失效（会话级 memo，资料基本不变）', async () => {
    mockFetchText.mockResolvedValue(ENTRY_HTML)
    await fetchNovelAuthorInfo('稳定作者')
    vi.setSystemTime(60 * 60 * 1000)
    await fetchNovelAuthorInfo('稳定作者')
    expect(mockFetchText).toHaveBeenCalledTimes(1)
  })
})
