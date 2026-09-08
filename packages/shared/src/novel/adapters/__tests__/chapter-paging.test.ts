/**
 * RuleBasedAdapter 章内分页（getChapterPage）单元测试
 *
 * 覆盖（长章拆多页场景）：
 *   - 配置 subPageUrl + pageCountPattern + filterTxt 的规则：
 *     第 1 页渲染 + totalPages=3（pageCountPattern 取分母），filterTxt 剥掉「第(N/M)页」标记
 *   - 第 2 页 URL 按 {base}_{page}.html 模板拼接（_2.html），仍能解析 totalPages
 *   - 未配置 subPageUrl 的旧规则回退：整章递归拼接，totalPages=1（阅读器整章渲染）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../utils', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../utils')>()
  return { ...mod, fetchText: vi.fn() }
})

import { fetchText } from '../utils'
import { RuleBasedAdapter } from '../sites/rule-based'
import type { NovelSourceRule } from '../rule-types'

const CHAPTER_URL = 'https://paging.novel.test/0/143/157432.html'

const pagingRule: NovelSourceRule = {
  name: '分页测试站',
  origin: 'https://paging.novel.test',
  content: {
    rules: {
      wrapContainer: { selector: 'article.font_max' },
      lineBreak: 'br',
      subPageUrl: '{base}_{page}.html',
      pageCountPattern: '第\\s*\\(?\\s*\\d+\\s*/\\s*(\\d+)\\s*\\)?\\s*页',
      pagination: { selector: 'a[id^="next"]' },
      filterTxt: '第\\s*\\(\\d+/\\d+\\)\\s*页',
    },
  },
}

/** 模拟正文页：article.font_max 正文 + 首尾「第(N/M)页」标记 + 页底下一章链接 */
function pageHtml(page: number, total: number, paragraphs: string[], nextHref: string): string {
  const body = paragraphs.map(p => `&nbsp;&nbsp;&nbsp;&nbsp;${p}`).join('<br><br>')
  return [
    '<!DOCTYPE html><html><body>',
    '<article class="font_max">',
    `<br>&nbsp;&nbsp;&nbsp;&nbsp;第(${page}/${total})页<br><br>${body}<br>&nbsp;&nbsp;&nbsp;&nbsp;第(${page}/${total})页<br><br>`,
    '</article>',
    `<div class="row nav-bottom"><a id="next" href="${nextHref}">下一章</a></div>`,
    '</body></html>',
  ].join('\n')
}

describe('RuleBasedAdapter.getChapterPage（章内分页懒加载）', () => {
  beforeEach(() => {
    vi.mocked(fetchText).mockReset()
  })

  it('第 1 页：返回单页正文 + totalPages=3，filterTxt 剥掉分页标记', async () => {
    const adapter = new RuleBasedAdapter(structuredClone(pagingRule))
    vi.mocked(fetchText).mockResolvedValue(pageHtml(1, 3, ['第一段', '第二段'], '/0/143/157432_2.html'))

    const result = await adapter.getChapterPage(CHAPTER_URL, 1)

    expect(fetchText).toHaveBeenCalledWith(CHAPTER_URL, undefined)
    expect(result.totalPages).toBe(3)
    expect(result.content).toContain('第一段')
    expect(result.content).toContain('第二段')
    expect(result.content).not.toMatch(/第\(\d+\/\d+\)页/)
  })

  it('第 2 页：按 subPageUrl 模板拼接 _2.html 请求，仍能解析 totalPages=3', async () => {
    const adapter = new RuleBasedAdapter(structuredClone(pagingRule))
    vi.mocked(fetchText).mockResolvedValue(pageHtml(2, 3, ['第二页内容甲', '第二页内容乙'], '/0/143/157432_3.html'))

    const result = await adapter.getChapterPage(CHAPTER_URL, 2)

    expect(fetchText).toHaveBeenCalledWith('https://paging.novel.test/0/143/157432_2.html', undefined)
    expect(result.totalPages).toBe(3)
    expect(result.content).toContain('第二页内容甲')
    expect(result.content).not.toMatch(/第\(\d+\/\d+\)页/)
  })

  it('未配置 subPageUrl 的旧规则回退：整章递归拼接，totalPages=1', async () => {
    const rule = structuredClone(pagingRule)
    if (!rule.content) throw new Error('rule.content missing')
    // 模拟旧规则：无 subPageUrl / pageCountPattern / filterTxt，仅靠 a[id^=next] 递归拼接
    rule.content.rules = {
      wrapContainer: { selector: 'article.font_max' },
      lineBreak: 'br',
      pagination: { selector: 'a[id^="next"]' },
    }
    const adapter = new RuleBasedAdapter(rule)
    vi.mocked(fetchText).mockImplementation(async (url) => {
      if (url === CHAPTER_URL) return pageHtml(1, 3, ['第一段', '第二段'], '/0/143/157432_2.html')
      if (url === 'https://paging.novel.test/0/143/157432_2.html') return pageHtml(2, 3, ['第三段', '第四段'], '/0/143/157432_3.html')
      if (url === 'https://paging.novel.test/0/143/157432_3.html') return pageHtml(3, 3, ['第五段'], '/0/143/157433.html')
      return ''
    })

    const result = await adapter.getChapterPage(CHAPTER_URL, 1)

    expect(result.totalPages).toBe(1)
    expect(result.content).toContain('第一段')
    expect(result.content).toContain('第三段')
    expect(result.content).toContain('第五段')
    // 旧规则无 filterTxt，分页标记保留（这正是 sourceA 改写前用户看到的症状）
    expect(result.content).toMatch(/第\(\d+\/\d+\)页/)
  })

  it('options 透传：timeout/retries 传给 fetchText（阅读器探测第 1 页快失败用）', async () => {
    const adapter = new RuleBasedAdapter(structuredClone(pagingRule))
    vi.mocked(fetchText).mockResolvedValue(pageHtml(1, 3, ['第一段'], '/0/143/157432_2.html'))

    await adapter.getChapterPage(CHAPTER_URL, 1, { timeout: 8000, retries: 1 })

    expect(fetchText).toHaveBeenCalledWith(CHAPTER_URL, { timeout: 8000, retries: 1 })
  })
})

// ─── preloadAllChapters 跨页判重（2026-09 审查 P0-1 回归） ──────────────
// 共享 seen 传入 collectChapterLinks 后，url 已在页内收集时记入 seen ——
// 若合并循环再用 !seen.has 过滤会恒 false，把第 2 页起的章节全部丢掉。

const catalogRule: NovelSourceRule = {
  name: '分页目录测试站',
  origin: 'https://catalog.novel.test',
  catalogs: {
    rules: {
      wrapContainer: { selector: 'div.catalog a' },
      // preloadAllChapters 不消费 infomation,仅满足类型必填
      infomation: {},
      pagination: { selector: 'div.page-box' },
    },
  },
}

function catalogPage(links: Array<{ href: string, title: string }>): string {
  const body = links.map(l => `<a href="${l.href}">${l.title}</a>`).join('\n')
  return `<html><body><div class="catalog">${body}</div></body></html>`
}

describe('RuleBasedAdapter.preloadAllChapters（index_N 分页跨页判重）', () => {
  beforeEach(() => {
    vi.mocked(fetchText).mockReset()
  })

  it('3 页目录：第 2/3 页章节全部并入，不被共享 seen 二次过滤丢章', async () => {
    const bookId = 'https://catalog.novel.test/0/143/157432/index.html'
    vi.mocked(fetchText).mockImplementation(async (url: string) => {
      if (url === bookId) {
        return catalogPage([
          { href: '/0/143/157432_1.html', title: '第一章' },
          { href: '/0/143/157432_2.html', title: '第二章' },
        ])
          + '<div class="page-box"><a href="/0/143/157432/index_2.html">2</a><a href="/0/143/157432/index_3.html">3</a></div>'
      }
      if (url === 'https://catalog.novel.test/0/143/157432/index_2.html') {
        return catalogPage([{ href: '/0/143/157432_3.html', title: '第三章' }])
      }
      if (url === 'https://catalog.novel.test/0/143/157432/index_3.html') {
        return catalogPage([{ href: '/0/143/157432_4.html', title: '第四章' }])
      }
      return ''
    })

    const adapter = new RuleBasedAdapter(structuredClone(catalogRule))
    const chapters = await adapter.preloadAllChapters(bookId)

    expect(chapters.map(c => c.title)).toEqual(['第一章', '第二章', '第三章', '第四章'])
  })

  it('分页边界重复章节仍去重（seen 判重职责不回退）', async () => {
    const bookId = 'https://catalog.novel.test/0/143/157432b/index.html'
    vi.mocked(fetchText).mockImplementation(async (url: string) => {
      if (url === bookId) {
        return catalogPage([
          { href: '/0/143/157432b_1.html', title: '第一章' },
          { href: '/0/143/157432b_2.html', title: '第二章' },
        ])
          + '<div class="page-box"><a href="/0/143/157432b/index_2.html">2</a></div>'
      }
      // 分页边界：第 2 页重复给出第二章的链接
      if (url === 'https://catalog.novel.test/0/143/157432b/index_2.html') {
        return catalogPage([
          { href: '/0/143/157432b_2.html', title: '第二章' },
          { href: '/0/143/157432b_3.html', title: '第三章' },
        ])
      }
      return ''
    })

    const adapter = new RuleBasedAdapter(structuredClone(catalogRule))
    const chapters = await adapter.preloadAllChapters(bookId)
    expect(chapters.map(c => c.title)).toEqual(['第一章', '第二章', '第三章'])
  })
})
