/**
 * 内置规则注册冒烟测试
 *
 * 直接测 builtInRules + RuleBasedAdapter（避开 factory 里 Pinia store 依赖）：
 *   - 规则数量 / key 唯一（key 由 origin 推导，需与适配器注册一致）
 *   - 每条规则能力声明与配置一致
 *   - 7 个 so-novel 移植源均已注册且具备详情 + 阅读能力
 */
import { describe, it, expect } from 'vitest'
import { builtInRules } from './rules'
import { RuleBasedAdapter } from './sites/rule-based'

function keyOf(origin: string): string {
  return origin
    .replace(/^https?:\/\//, '')
    .replace(/[./]/g, '_')
    .replace(/_+$/, '')
}

describe('内置规则注册', () => {
  it('共 12 条内置规则且 key 唯一', () => {
    expect(builtInRules).toHaveLength(12)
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
        rank: false,
        category: false,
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
})