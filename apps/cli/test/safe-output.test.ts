import { describe, expect, it } from 'vitest'
import { clipString, DEFAULT_MAX_STRING, redactDeep, safeString } from '../src/core/safe-output'
import { redactText, redactUrl } from '../src/redact'

describe('redactUrl userinfo', () => {
  it('user:password@ 整段打码，host 保留', () => {
    expect(redactUrl('https://user:secret@dav.example.com/dav/?x=1')).toBe('https://***@dav.example.com/dav/?x=1')
    expect(redactUrl('http://token123@example.com/a')).toBe('http://***@example.com/a')
  })

  it('无 userinfo 不受影响；路径里的 @ 不误伤', () => {
    expect(redactUrl('https://a.com/@user/list')).toBe('https://a.com/@user/list')
  })

  it('redactText 同样生效', () => {
    expect(redactText('webdav 失败 https://u:p@1.2.3.4/dav')).toBe('webdav 失败 https://***@1.2.3.4/dav')
  })
})

describe('safeString', () => {
  it('URL 查询串整体丢弃（不依赖参数名清单）', () => {
    expect(safeString('[http] https://a.com/api.php/provide/vod?ac=class&wd=x HTTP 403'))
      .toBe('[http] https://a.com/api.php/provide/vod?… HTTP 403')
    expect(safeString('https://cdn/x.m3u8?Signature=abc&Key-Pair-Id=def')).toBe('https://cdn/x.m3u8?…')
  })

  it('没有查询串的 URL 原样保留', () => {
    expect(safeString('https://a.com/x/y.m3u8')).toBe('https://a.com/x/y.m3u8')
  })

  it('CJK / 全角标点作为 URL 终止符，不被吞掉', () => {
    expect(safeString('（https://a.com/x?t=1）')).toBe('（https://a.com/x?…）')
  })

  it('控制字符、零宽字符、双向覆盖符被压成空格', () => {
    expect(safeString('标题\u0000换\u000B行\u200B词\u202Ereverse\u2066x'))
      .toBe('标题 换 行 词 reverse x')
  })

  it('超长字符串截断并带省略号', () => {
    const out = safeString('x'.repeat(DEFAULT_MAX_STRING + 50))
    expect(out).toHaveLength(DEFAULT_MAX_STRING + 1)
    expect(out.endsWith('…')).toBe(true)
    expect(clipString('abc', 2)).toBe('ab…')
  })
})

describe('redactDeep', () => {
  it('嵌套对象 / 数组里的字符串全部安全化', () => {
    const input = {
      status: 'ok',
      checks: { l0: { ok: true, reason: 'https://a.com/?token=abc' } },
      list: ['https://b.com/p?sign=z', 3, null, true],
    }
    const out = redactDeep(input)
    expect(out.checks.l0.reason).toBe('https://a.com/?…')
    expect(out.list[0]).toBe('https://b.com/p?…')
    expect(out.list.slice(1)).toEqual([3, null, true])
  })

  it('键名敏感的字符串值整值打码（不看内容里有没有 URL）', () => {
    const out = redactDeep({ headers: { Cookie: 'a=b', 'Set-Cookie': 'c=d', Authorization: 'Bearer x' }, password: 'p@ss', token: 't', nested: { apiKey: 'k' } })
    expect(out.headers).toEqual({ Cookie: '***', 'Set-Cookie': '***', Authorization: '***' })
    expect(out.password).toBe('***')
    expect(out.token).toBe('***')
    expect(out.nested.apiKey).toBe('***')
  })

  it('不 mutate 入参；普通键名不受影响', () => {
    const input = { checks: {}, tokenCount: '3', monkey: 'ok', keyword: '斗破' }
    const out = redactDeep(input)
    expect(out).toEqual({ checks: {}, tokenCount: '3', monkey: 'ok', keyword: '斗破' })
    expect(input.tokenCount).toBe('3')
  })

  it('标量与 null 原样返回', () => {
    expect(redactDeep(null)).toBeNull()
    expect(redactDeep(7)).toBe(7)
    expect(redactDeep(true)).toBe(true)
  })
})
