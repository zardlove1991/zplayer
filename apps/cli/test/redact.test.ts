import { describe, expect, it } from 'vitest'
import { redactUrl, redactText } from '../src/redact'

describe('redactUrl', () => {
  it('命中凭据键掩码，普通参数保留', () => {
    expect(redactUrl('https://a/x?token=abc&ts=123'))
      .toBe('https://a/x?token=***&ts=123')
    expect(redactUrl('https://a/x?SecurityKey=k1&sign=s2&drpy_token=t3&password=p4&secret=s5&auth=a6&apikey=k7'))
      .not.toMatch(/k1|s2|t3|p4|s5|a6|k7/)
  })

  it('无 query 原样返回', () => {
    expect(redactUrl('https://a/x/y.m3u8')).toBe('https://a/x/y.m3u8')
  })
})

describe('redactText', () => {
  it('文本中的 URL 被掩码', () => {
    expect(redactText('失败：https://a/x?token=abc 拉取错误'))
      .toBe('失败：https://a/x?token=*** 拉取错误')
  })
})
