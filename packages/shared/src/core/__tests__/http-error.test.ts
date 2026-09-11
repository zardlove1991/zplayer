import { describe, it, expect } from 'vitest'
import { HttpError, describeHttpError, isHttpError } from '../http-error'

describe('HttpError', () => {
  it('message 默认格式含 kind / url / status', () => {
    const e = new HttpError({ kind: 'http', url: 'https://a.com/x', status: 502, raw: 'HTTP 502' })
    expect(e.message).toBe('[http] https://a.com/x (HTTP 502)')
    expect(e.name).toBe('HttpError')
    expect(e).toBeInstanceOf(Error)
  })

  it('自定义 message 与 toLogObject', () => {
    const e = new HttpError({ kind: 'timeout', url: 'https://a.com', raw: 'request:fail timeout' }, 'custom')
    expect(e.message).toBe('custom')
    expect(e.toLogObject()).toEqual({ kind: 'timeout', url: 'https://a.com', status: undefined, raw: 'request:fail timeout' })
  })

  it('from：HttpError 原样透传；未知异常兜底 network 保留原文；非 Error 值 String 化', () => {
    const original = new HttpError({ kind: 'cleartext-blocked', url: 'u', raw: 'r' })
    expect(HttpError.from(original, 'other')).toBe(original)
    const wrapped = HttpError.from(new Error('boom'), 'https://a.com')
    expect(wrapped.kind).toBe('network')
    expect(wrapped.raw).toBe('boom')
    expect(HttpError.from('plain-string', 'u').raw).toBe('plain-string')
  })

  it('isHttpError 类型守卫', () => {
    expect(isHttpError(new HttpError({ kind: 'network', url: 'u' }))).toBe(true)
    expect(isHttpError(new Error('x'))).toBe(false)
    expect(isHttpError(null)).toBe(false)
  })

  it('describeHttpError：HttpError 出完整判读文案；普通 Error 原样', () => {
    const e = new HttpError({ kind: 'cleartext-blocked', url: 'http://a.com/api', raw: 'request:fail' })
    const text = describeHttpError(e)
    expect(text).toContain('[cleartext-blocked]')
    expect(text).toContain('http://a.com/api')
    expect(text).toContain('明文 HTTP')
    expect(text).toContain('（request:fail）')
    expect(describeHttpError(new Error('plain'))).toBe('plain')
    expect(describeHttpError('raw-value')).toBe('raw-value')
  })
})
