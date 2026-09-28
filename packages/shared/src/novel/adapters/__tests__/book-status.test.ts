/**
 * RuleBasedAdapter 连载状态/更新时间解析单元测试
 *
 * 覆盖：
 *   - 显式 status 选择器优先（meta 站）
 *   - 无选择器时「状态：」前缀兜底扫描（杰奇 CMS 系 <p> 文本）
 *   - 兜底词表校验：授权状态：VIP 类同形字段不采信；超长简介段落排除
 *   - latestUpdateTime 选择器 → book.lastUpdateTime（断更判定数据源）
 *   - 搜索结果 status 选择器解析
 *   - normalizeNovelStatus 归一化（含「未完结」必须归 ongoing 的顺序敏感 case）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../utils', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../utils')>()
  return { ...mod, fetchText: vi.fn() }
})

import { fetchText } from '../utils'
import { RuleBasedAdapter } from '../sites/rule-based'
import { normalizeNovelStatus } from '../../utils/novel-status'
import type { NovelSourceRule } from '../rule-types'

const DETAIL_URL = 'https://status.novel.test/book/1/'

const baseRule: NovelSourceRule = {
  name: '状态测试站',
  origin: 'https://status.novel.test',
  catalogs: {
    rules: {
      wrapContainer: { selector: 'ul.chapter-list a' },
      infomation: {
        bookName: { selector: 'meta[property="og:novel:book_name"]' },
        author: { selector: 'meta[property="og:novel:author"]' },
        latestChapter: { selector: 'meta[property="og:novel:latest_chapter_name"]' },
        latestUpdateTime: { selector: 'meta[property="og:novel:update_time"]' },
      },
    },
  },
}

/** 杰奇 CMS 风格详情页：meta 头信息 + info 区状态文本 + 章节列表 */
function detailHtml(opts: { statusMeta?: string } = {}): string {
  const statusMeta = opts.statusMeta
    ? `\n<meta property="og:novel:status" content="${opts.statusMeta}">`
    : ''
  return `<!DOCTYPE html><html><head>
<meta property="og:novel:book_name" content="测试书名">
<meta property="og:novel:author" content="测试作者">
<meta property="og:novel:latest_chapter_name" content="第10章 大结局前夜">
<meta property="og:novel:update_time" content="2026-09-01 08:00:00">${statusMeta}
</head><body>
<div class="info">
  <p>作者：测试作者</p>
  <p>状态：连载中</p>
  <p>最后更新：2026-09-01</p>
  <p>授权状态：VIP专属</p>
</div>
<div id="intro">这是一段刻意写得很长的书籍简介，中间提到了状态：完结的字样，但因为整段文本远超兜底扫描的长度上限，绝不允许被当成连载状态采信。</div>
<ul class="chapter-list">
  <li><a href="/book/1/1000.html">第1章 开端</a></li>
</ul>
</body></html>`
}

describe('RuleBasedAdapter 连载状态解析（getBookDetail）', () => {
  beforeEach(() => {
    vi.mocked(fetchText).mockReset()
  })

  it('无 status 选择器：「状态：」兜底扫描命中详情页，授权状态/长简介不误报，lastUpdateTime 接通', async () => {
    const adapter = new RuleBasedAdapter(structuredClone(baseRule))
    vi.mocked(fetchText).mockResolvedValue(detailHtml())

    const book = await adapter.getBookDetail(DETAIL_URL)

    expect(book.status).toBe('连载中')
    expect(book.lastUpdateTime).toBe('2026-09-01 08:00:00')
    expect(book.title).toBe('测试书名')
    expect(book.latestChapter).toBe('第10章 大结局前夜')
  })

  it('配置了 status 选择器：选择器值优先，不跑兜底扫描', async () => {
    const rule = structuredClone(baseRule)
    rule.catalogs!.rules.infomation.status = { selector: 'meta[property="og:novel:status"]' }
    const adapter = new RuleBasedAdapter(rule)
    vi.mocked(fetchText).mockResolvedValue(detailHtml({ statusMeta: '已完结' }))

    const book = await adapter.getBookDetail(DETAIL_URL)

    expect(book.status).toBe('已完结')
  })

  it('页面只有非连载语义的「xx状态：」字段时不采信，status 留空', async () => {
    const adapter = new RuleBasedAdapter(structuredClone(baseRule))
    vi.mocked(fetchText).mockResolvedValue(`<!DOCTYPE html><html><head>
<meta property="og:novel:book_name" content="测试书名">
</head><body>
<div class="info"><p>授权状态：VIP专属</p><p>审核状态：已通过</p></div>
</body></html>`)

    const book = await adapter.getBookDetail(DETAIL_URL)

    expect(book.status).toBeUndefined()
  })

  it('无 status 选择器时回退杰奇系 OG meta 惯例（og:novel:status）', async () => {
    const adapter = new RuleBasedAdapter(structuredClone(baseRule))
    vi.mocked(fetchText).mockResolvedValue(`<!DOCTYPE html><html><head>
<meta property="og:novel:book_name" content="测试书名">
<meta property="og:novel:status" content="完本">
</head><body>
<div class="info"><p>作者：测试作者</p></div>
</body></html>`)

    const book = await adapter.getBookDetail(DETAIL_URL)

    expect(book.status).toBe('完本')
  })
})

describe('RuleBasedAdapter 详情字段 nthchild（extractMetaOrEl）', () => {
  beforeEach(() => {
    vi.mocked(fetchText).mockReset()
  })

  // 站点详情页的作者/状态常是 .info 容器里无 class 标记的第 N 个 <p>，
  // 只能按序号取 —— extractMetaOrEl 必须与 extractText 一样支持 nthchild（2026-09-29）
  it('catalogs.infomation 按 nthchild 取无标记 <p> 行，handler 剥前缀', async () => {
    const rule: NovelSourceRule = {
      name: 'nth详情站',
      origin: 'https://nth.novel.test',
      catalogs: {
        urlTemplate: 'https://nth.novel.test/book/%s/index.html',
        idRegex: 'book/(\\d+)',
        rules: {
          wrapContainer: { selector: 'dl dd a' },
          infomation: {
            author: { selector: '.bd p', nthchild: 2, handler: { replace: '^作者：', replaceValue: '' } },
            status: { selector: '.bd p', nthchild: 3, handler: { replace: '^.*?状态：', replaceValue: '' } },
          },
        },
      },
    }
    const adapter = new RuleBasedAdapter(rule)
    vi.mocked(fetchText).mockResolvedValue(`<!DOCTYPE html><html><body>
<div class="bd"><p>分类：玄幻</p><p>类型：长篇</p><p>作者：张三</p><p>状态：在更 - 连载中</p></div>
<dl><dd><a href='/book/1/100.html'>第1章 开端</a></dd></dl>
</body></html>`)

    const book = await adapter.getBookDetail('https://nth.novel.test/book/1/')

    expect(book.author).toBe('张三')
    expect(book.status).toBe('在更 - 连载中')
  })
})

describe('RuleBasedAdapter 搜索结果状态解析', () => {
  beforeEach(() => {
    vi.mocked(fetchText).mockReset()
  })

  it('search 规则配置 status 选择器时结果透传状态', async () => {
    const rule: NovelSourceRule = {
      name: '搜索状态站',
      origin: 'https://search.novel.test',
      search: {
        pathname: '/search',
        method: 'get',
        query: { kw: { type: 'query' } },
        rules: {
          wrapContainer: { selector: 'div.item' },
          infomation: {
            bookName: { selector: 'h3 a' },
            author: { selector: 'span.author' },
            pathname: { selector: 'h3 a' },
            status: { selector: 'span.status' },
          },
        },
      },
    }
    const adapter = new RuleBasedAdapter(rule)
    vi.mocked(fetchText).mockResolvedValue(`<html><body>
<div class="item">
  <h3><a href="/book/1/">测试书</a></h3>
  <span class="author">测试作者</span>
  <span class="status">连载中</span>
</div>
</body></html>`)

    const results = await adapter.search('测试')

    expect(results).toHaveLength(1)
    expect(results[0].status).toBe('连载中')
  })
})

describe('normalizeNovelStatus 归一化', () => {
  it('连载语义 → ongoing（含「未完结」这类带完字的反例）', () => {
    expect(normalizeNovelStatus('连载中')).toBe('ongoing')
    expect(normalizeNovelStatus('连载')).toBe('ongoing')
    expect(normalizeNovelStatus('未完结')).toBe('ongoing')
    expect(normalizeNovelStatus('未完待续')).toBe('ongoing')
    expect(normalizeNovelStatus('連載中')).toBe('ongoing')
    expect(normalizeNovelStatus('ongoing')).toBe('ongoing')
  })

  it('完结语义 → finished（简繁/完本/英文）', () => {
    expect(normalizeNovelStatus('已完结')).toBe('finished')
    expect(normalizeNovelStatus('完本')).toBe('finished')
    expect(normalizeNovelStatus('完結')).toBe('finished')
    expect(normalizeNovelStatus('全文完')).toBe('finished')
    expect(normalizeNovelStatus('finished')).toBe('finished')
  })

  it('空值与无关文案 → unknown', () => {
    expect(normalizeNovelStatus('')).toBe('unknown')
    expect(normalizeNovelStatus(undefined)).toBe('unknown')
    expect(normalizeNovelStatus('VIP专属')).toBe('unknown')
  })
})
