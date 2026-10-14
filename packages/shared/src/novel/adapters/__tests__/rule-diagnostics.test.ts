/**
 * 批次 D：novel rule-based 引擎诊断通道集成测试。
 * 验证「失效源能看出哪一步没命中」：net 事件（请求可见）+ summary 聚合
 * （wrapContainer 0 命中 → 全部字段选择器未命中计数）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getRuleDiagEvents, resetRuleDiagForTests } from '../../../core/rule-diagnostics'
import { RuleBasedAdapter } from '../sites/rule-based'
import type { NovelSourceRule } from '../rule-types'

vi.mock('../utils', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../utils')>()
  return { ...orig, fetchText: vi.fn() }
})

import { fetchText } from '../utils'
const mockFetch = vi.mocked(fetchText)

const RULE: NovelSourceRule = {
  name: '诊断测试源',
  origin: 'https://diag.example.com',
  search: {
    pathname: '/search',
    method: 'get',
    query: { q: { type: 'query' } },
    rules: {
      wrapContainer: { selector: '.result-list .item' },
      infomation: {
        bookName: { selector: '.title' },
        author: { selector: '.author' },
        pathname: { selector: 'a.book-link' },
      },
    },
  },
}

beforeEach(() => {
  resetRuleDiagForTests()
  mockFetch.mockReset()
})

describe('RuleBasedAdapter 诊断埋点', () => {
  it('搜索：net 事件 + 条目字段未命中聚合成 summary', async () => {
    // 两个条目，bookName 命中、author 选择器在页面上不存在 → 未命中×2
    mockFetch.mockResolvedValue(`
      <div class="result-list">
        <div class="item"><h3 class="title">书甲</h3><a class="book-link" href="/b/1">链</a></div>
        <div class="item"><h3 class="title">书乙</h3><a class="book-link" href="/b/2">链</a></div>
      </div>`)
    const adapter = new RuleBasedAdapter(RULE)
    const results = await adapter.search('关键词')

    expect(results).toHaveLength(2)
    const events = getRuleDiagEvents()
    // 1 net（搜索请求）+ 1 summary（操作收尾）
    expect(events.filter(e => e.kind === 'net')).toHaveLength(1)
    const summary = events.find(e => e.kind === 'summary')!
    expect(summary.message).toContain('2 项')
    expect(summary.message).toContain('选择器未命中 .author×2')
    expect(summary.sourceName).toBe('诊断测试源')
  })

  it('wrapContainer 全空（反爬页/结构变更）→ 条目 0 + 未命中计数可见', async () => {
    mockFetch.mockResolvedValue('<html><body>验证码页</body></html>')
    const adapter = new RuleBasedAdapter(RULE)
    const results = await adapter.search('关键词')

    expect(results).toHaveLength(0)
    const summary = getRuleDiagEvents().find(e => e.kind === 'summary')!
    expect(summary.message).toContain('0 项')
  })

  it('网络失败 → net ✗ 事件 + error summary', async () => {
    mockFetch.mockRejectedValue(new Error('HTTP 403'))
    const adapter = new RuleBasedAdapter(RULE)
    await expect(adapter.search('关键词')).rejects.toThrow('403')

    const events = getRuleDiagEvents()
    expect(events.find(e => e.kind === 'net')!.message).toContain('✗')
    expect(events.find(e => e.kind === 'error')!.message).toContain('403')
  })
})
