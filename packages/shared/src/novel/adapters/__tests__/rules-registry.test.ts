/**
 * 内置规则注册冒烟测试
 *
 * 直接测 builtInRules + RuleBasedAdapter（避开 factory 里 Pinia store 依赖）：
 *   - 规则数量 / key 唯一（key 由 origin 推导，需与适配器注册一致）
 *   - 每条规则能力声明与配置一致
 *   - 7 个 so-novel 移植源均已注册且具备详情 + 阅读能力
 */
import { describe, it, expect } from 'vitest'
import { builtInRules } from '../rules'
import { RuleBasedAdapter, normalizeCategoryId, parseRuleListPage } from '../sites/rule-based'
import type { ListPageRule } from '../rule-types'

function keyOf(origin: string): string {
  return origin
    .replace(/^https?:\/\//, '')
    .replace(/[./]/g, '_')
    .replace(/_+$/, '')
}

describe('内置规则注册', () => {
  it('共 11 条内置规则且 key 唯一', () => {
    expect(builtInRules).toHaveLength(11)
    const keys = builtInRules.map(r => keyOf(r.origin))
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('每条规则可实例化且能力声明与配置一致', () => {
    for (const rule of builtInRules) {
      const adapter = new RuleBasedAdapter(rule)
      expect(adapter.key).toBe(keyOf(rule.origin))
      expect(adapter.name).toBeTruthy()
      expect(adapter.capabilities).toEqual({
        search: !!rule.search,
        detail: !!rule.catalogs,
        read: !!rule.content,
        rank: !!rule.rank,
        category: !!rule.category,
      })
    }
  })

  it('7 个 so-novel 移植源均已注册且至少具备详情 + 阅读', () => {
    const portedOrigins = [
      'https://www.22biqu.com', // biqu22
      'https://www.shuhaige.net', // shuhaige
      'https://www.ranwen8.cc', // ranwen8
      'https://www.wxsy.net', // wxsy
      'http://www.ujxsw.org', // ujxsw
      'http://www.xbiquwk.com', // xbiquwk
      'http://www.yeudusk.com', // yeudusk
    ]
    const byKey = new Map(builtInRules.map(r => [keyOf(r.origin), r]))
    for (const origin of portedOrigins) {
      const rule = byKey.get(keyOf(origin))
      expect(rule, `${origin} 已注册`).toBeTruthy()
      expect(rule!.catalogs, `${origin} 目录规则`).toBeTruthy()
      expect(rule!.content, `${origin} 正文规则`).toBeTruthy()
    }
  })

  it('origin 保真协议（明文 HTTP 源保持 http://，健康检测不再强制 https）', () => {
    const byKey = new Map(builtInRules.map(r => [keyOf(r.origin), r]))
    const adapter = new RuleBasedAdapter(byKey.get('www_yeudusk_com')!)
    expect(adapter.origin).toBe('http://www.yeudusk.com')
    expect(adapter.origin.startsWith('http://')).toBe(true)
    expect(new RuleBasedAdapter(byKey.get('www_ranwen8_cc')!).origin).toBe('https://www.ranwen8.cc')
  })
  it('ranwen8/wxsy 声明 qsbs base64 解码', () => {
    const byKey = new Map(builtInRules.map(r => [keyOf(r.origin), r]))
    expect(byKey.get('www_ranwen8_cc')!.content?.handler?.decodeQsbsBase64).toBe(true)
    expect(byKey.get('www_wxsy_net')!.content?.handler?.decodeQsbsBase64).toBe(true)
  })

  it('biquwu/biquge1 声明榜单 + 分类能力（biquwx 未声明；bqg50/xbiquge 域名失效已移除）', () => {
    const rankRules = builtInRules.filter(r => r.rank)
    expect(rankRules.map(r => r.origin)).toEqual(['https://www.biquwu.cc', 'https://www.biquge1.com'])
    const categoryRules = builtInRules.filter(r => r.category)
    expect(categoryRules.map(r => r.origin)).toEqual(['https://www.biquwu.cc', 'https://www.biquge1.com'])
    const biquwx = builtInRules.find(r => r.origin === 'https://www.biquwx.la')!
    expect(biquwx.rank).toBeUndefined()
    expect(biquwx.category).toBeUndefined()
    expect(builtInRules.find(r => r.origin === 'https://www.bqg50.com')).toBeUndefined()
    expect(builtInRules.find(r => r.origin === 'https://www.xbiquge.la')).toBeUndefined()
    const adapter = new RuleBasedAdapter(rankRules[0])
    expect(adapter.capabilities.rank).toBe(true)
    expect(adapter.capabilities.category).toBe(true)
    expect(adapter.getCategories()).toHaveLength(8)
  })

  it('biquwu 分类 id 为纯数字路径片段（/list{s}/ 拼接后 /list1/，不会出现 /listlist1/）', () => {
    const rule = builtInRules.find(r => r.origin === 'https://www.biquwu.cc')!
    const adapter = new RuleBasedAdapter(rule)
    expect(adapter.getCategories().map(c => c.id)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8'])
    const listUrl = rule.category!.listUrl.replace('{s}', adapter.getCategories()[0].id)
    expect(listUrl).toBe('/list1/')
    const pageUrl = rule.category!.pageUrl!.replace('{s}', adapter.getCategories()[0].id).replace('{page}', '2')
    expect(pageUrl).toBe('/list1/2.html')
  })

  it('normalizeCategoryId 兼容旧版 list 前缀（list1 → 1，避免 /listlist1/）', () => {
    expect(normalizeCategoryId('list1')).toBe('1')
    expect(normalizeCategoryId('1')).toBe('1')
    expect(normalizeCategoryId('List8')).toBe('8')
  })

  it('parseRuleListPage 能解析杰奇 CMS 的 <dl> 列表结构', () => {
    const rules: ListPageRule = {
      wrapContainer: { selector: 'dl' },
      pathname: { selector: 'h3 a' },
      bookName: { selector: 'h3 a' },
      image: { selector: 'dt a img' },
    }
    const html = `<html><body>
<dl>
  <dt><a href="/biquge/1_2/"><img src="/files/cover/1.jpg" alt="[玄幻]书名甲"></a></dt>
  <dd><h3><a href="/biquge/1_2/">[玄幻]书名甲</a></h3></dd>
  <dd class="book_other">作者：<span><a>作者甲</a></span></dd>
  <dd class="book_other">状态：连载中</dd>
  <dd class="book_other">最新章节：<a>第1章</a></dd>
</dl>
<dl>
  <dt><a href="/biquge/3_4/"><img src="/files/cover/2.jpg" alt="书名乙"></a></dt>
  <dd><h3><a href="/biquge/3_4/">书名乙</a></h3></dd>
  <dd class="book_other">作者：<span><a>作者乙</a></span></dd>
</dl>
</body></html>`
    const entries = parseRuleListPage(html, rules, 30, 'https://www.biquwu.cc')
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({
      title: '书名甲',
      category: '玄幻',
      author: '作者甲',
      status: '连载中',
      latestChapter: '第1章',
      sourceUrl: 'https://www.biquwu.cc/biquge/1_2/',
      coverUrl: 'https://www.biquwu.cc/files/cover/1.jpg',
    })
    expect(entries[1].title).toBe('书名乙')
    expect(entries[1].category).toBe('')
  })
})
