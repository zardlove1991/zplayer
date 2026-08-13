import { describe, it, expect } from 'vitest'
import {
  encodeConfigTransfer,
  decodeConfigTransfer,
  isConfigTransferQR,
} from '../config-transfer'

const fullPayload = {
  v: 1 as const,
  webdav: {
    url: 'https://dav.jianguoyun.com/dav',
    username: 'u',
    password: 'p',
    syncPassword: 's',
    remotePath: '/zplayer-sync',
  },
  aggregatePlugin: {
    enabled: true,
    filename: 'zplayer-aggregate.js',
  },
  ai: {
    presetId: 'opencode',
    baseURL: 'https://opencode.ai/zen/go/v1',
    model: 'deepseek-v4-flash',
    apiKey: 'sk-test',
  },
  tmdbApiKey: '0123456789abcdef0123456789abcdef',
}

describe('config transfer QR', () => {
  it('encode/decode 往返完整还原', () => {
    const raw = encodeConfigTransfer(fullPayload)
    expect(raw.startsWith('zpcfg1:')).toBe(true)
    expect(decodeConfigTransfer(raw)).toEqual(fullPayload)
  })

  it('缺少字段时只导入已有配置', () => {
    const raw = encodeConfigTransfer({ v: 1, tmdbApiKey: 'abc' })
    expect(decodeConfigTransfer(raw)).toEqual({ v: 1, tmdbApiKey: 'abc' })
  })

  it('非 zpcfg1 前缀直接拒绝', () => {
    expect(() => decodeConfigTransfer('https://example.com')).toThrow('不是 ZPlayer 配置二维码')
  })

  it('JSON 损坏报格式错误', () => {
    expect(() => decodeConfigTransfer('zpcfg1:{bad json')).toThrow('格式损坏')
  })

  it('null 等非法结构按格式错误处理', () => {
    expect(() => decodeConfigTransfer('zpcfg1:null')).toThrow('配置数据格式损坏')
  })

  it('版本不兼容报错', () => {
    expect(() => decodeConfigTransfer('zpcfg1:{"v":2}')).toThrow('版本不兼容')
  })

  it('isConfigTransferQR 不抛错', () => {
    expect(isConfigTransferQR('zpcfg1:{}')).toBe(true)
    expect(isConfigTransferQR('zpcfg2:{}')).toBe(false)
    expect(isConfigTransferQR('')).toBe(false)
  })
})
