import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  beginRuleDiag, clearRuleDiag, diagNet, diagNote, endRuleDiag,
  getRuleDiagEvents, resetRuleDiagForTests, subscribeRuleDiag,
} from '../rule-diagnostics'

beforeEach(() => {
  resetRuleDiagForTests()
})

describe('core/rule-diagnostics 环形事件流', () => {
  it('net 即时推送 + summary 聚合未命中计数 top6', () => {
    const s = beginRuleDiag({ domain: 'novel', source: 'k', sourceName: '源', op: 'search' })
    diagNet(s, 'https://host.example/search?q=x', 12, true, '2KB')

    for (let i = 0; i < 9; i++) diagNote(s, `选择器未命中 .a`)
    diagNote(s, `选择器未命中 .b`)
    endRuleDiag(s, true, '3 项')

    const events = getRuleDiagEvents()
    expect(events).toHaveLength(2)
    expect(events[0].kind).toBe('net')
    expect(events[0].message).toContain('/search?q=x')
    expect(events[1].kind).toBe('summary')
    expect(events[1].message).toContain('.a×9')
    expect(events[1].message).toContain('.b×1')
  })

  it('无 session 的 diagNote/diagNet 是 no-op（引擎快路径零开销）', () => {
    diagNote(null, 'x')
    diagNet(null, 'https://h/x', 1, true)
    expect(getRuleDiagEvents()).toHaveLength(0)
  })

  it('error 收尾 kind=error 且带未命中明细', () => {
    const s = beginRuleDiag({ domain: 'comic', source: 'c', sourceName: '漫', op: 'content' })
    diagNote(s, 'attr 空 src @.pic')
    endRuleDiag(s, false, '获取正文失败')
    const e = getRuleDiagEvents()[0]
    expect(e.kind).toBe('error')
    expect(e.message).toContain('attr 空 src @.pic')
  })

  it('环形 300 条封顶 + 订阅实时推送 + clearRuleDiag', () => {
    const seen: number[] = []
    const off = subscribeRuleDiag(e => seen.push(e.id))
    for (let i = 0; i < 320; i++) {
      const s = beginRuleDiag({ domain: 'novel', source: 'k', sourceName: 'n', op: 'op' })
      endRuleDiag(s, true, 'x')
    }
    expect(seen).toHaveLength(320)              // 订阅不过滤
    expect(getRuleDiagEvents()).toHaveLength(300) // 环封顶
    expect(getRuleDiagEvents()[0].message).toContain('x') // 最老的被挤出
    clearRuleDiag()
    expect(getRuleDiagEvents()).toHaveLength(0)
    off()
  })

  it('订阅方抛错不影响引擎与其它订阅方', () => {
    const off1 = subscribeRuleDiag(() => { throw new Error('subscriber bug') })
    let got = 0
    const off2 = subscribeRuleDiag(() => { got++ })
    const s = beginRuleDiag({ domain: 'novel', source: 'k', sourceName: 'n', op: 'op' })
    expect(() => endRuleDiag(s, true, 'ok')).not.toThrow()
    expect(got).toBe(1)
    off1()
    off2()
  })
})
