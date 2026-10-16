import { describe, expect, it } from 'vitest'
import { applyDanmakuShield, createShieldMatcher, validateShieldPattern } from '../shield'
import type { DanmakuShieldRule } from '../shield'
import type { DanmakuItem } from '../types'

function rule(pattern: string, kind: DanmakuShieldRule['kind'] = 'text', enabled = true): DanmakuShieldRule {
  return { id: `r-${pattern}`, pattern, kind, enabled }
}

function item(text: string, time = 1): DanmakuItem {
  return { time, text }
}

describe('validateShieldPattern', () => {
  it('空/纯空白规则拒绝', () => {
    expect(validateShieldPattern('', 'text')).toMatch(/不能为空/)
    expect(validateShieldPattern('   ', 'regex')).toMatch(/不能为空/)
  })

  it('text 恒合法（子串无需转义）', () => {
    expect(validateShieldPattern('a[b(.*)c', 'text')).toBeNull()
  })

  it('regex 非法正则给出可读错误', () => {
    expect(validateShieldPattern('[unclosed', 'regex')).toMatch(/正则不合法/)
    expect(validateShieldPattern('ok(\\d+)?', 'regex')).toBeNull()
  })

  it('超长规则拒绝（ReDoS 启发式防线，审核补）', () => {
    expect(validateShieldPattern('a'.repeat(129), 'text')).toMatch(/过长/)
    expect(validateShieldPattern('a'.repeat(128), 'text')).toBeNull()
  })
})

describe('createShieldMatcher / applyDanmakuShield', () => {
  it('无规则 / 全 disabled / 空模式 → 返回 null 快路径，原数组透传', () => {
    expect(createShieldMatcher([])).toBeNull()
    expect(createShieldMatcher([rule('x', 'text', false)])).toBeNull()
    expect(createShieldMatcher([rule('   ', 'text')])).toBeNull()

    const items = [item('hello'), item('world')]
    expect(applyDanmakuShield(items, [])).toBe(items)
  })

  it('text 规则：不区分大小写子串命中', () => {
    const out = applyDanmakuShield(
      [item('这男主真帅'), item('NA卡了'), item('前排')],
      [rule('卡了')],
    )
    expect(out.map(i => i.text)).toEqual(['这男主真帅', '前排'])
  })

  it('regex 规则：i 标志正则命中', () => {
    const out = applyDanmakuShield(
      [item('Episode 12 is great'), item('episode 3 ok'), item('nothing')],
      [rule('episode\\s+\\d+', 'regex')],
    )
    expect(out.map(i => i.text)).toEqual(['nothing'])
  })

  it('多规则 OR 语义 + 入参数组不被改动', () => {
    const items = [item('广告1'), item('正常'), item('spam here')]
    const out = applyDanmakuShield(items, [rule('广告'), rule('spam', 'text', false)])
    expect(out.map(i => i.text)).toEqual(['正常', 'spam here'])
    expect(items).toHaveLength(3)
  })

  it('store 里混入非法正则不炸、静默跳过该条（防手改 localStorage）', () => {
    const out = applyDanmakuShield(
      [item('aaa'), item('bbb')],
      [rule('[bad', 'regex'), rule('bbb')],
    )
    expect(out.map(i => i.text)).toEqual(['aaa'])
  })
})
