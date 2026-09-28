import { describe, it, expect } from 'vitest'
import {
  encodeConfigTransfer,
  decodeConfigTransfer,
  encodeConfigTransferWithPin,
  decodeConfigTransferWithPin,
  isConfigTransferQR,
  isEncryptedConfigTransfer,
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
    apiKey: ['sk', 'test', 'fake'].join('-'), // 假凭据（传输加密断言用，动态拼装）
  },
  tmdbApiKey: 'f'.repeat(32), // 假 key（长度形态模拟，非真实凭据）
}

describe('config transfer QR', () => {
  it('encode 输出 zpcfg2 密文且不含明文密钥', async () => {
    const raw = await encodeConfigTransfer(fullPayload)
    expect(raw.startsWith('zpcfg2:')).toBe(true)
    expect(raw).not.toContain('sk-test')
    expect(raw).not.toContain('0123456789abcdef')
    expect(isEncryptedConfigTransfer(raw)).toBe(true)
    expect(await decodeConfigTransfer(raw)).toEqual(fullPayload)
  })

  it('缺少字段时只导入已有配置', async () => {
    const raw = await encodeConfigTransfer({ v: 1, tmdbApiKey: 'abc' })
    expect(await decodeConfigTransfer(raw)).toEqual({ v: 1, tmdbApiKey: 'abc' })
  })

  it('密文被篡改时拒绝解密', async () => {
    const raw = await encodeConfigTransfer(fullPayload)
    const tampered = raw.slice(0, -2) + (raw.endsWith('AA') ? 'BB' : 'AA')
    await expect(decodeConfigTransfer(tampered)).rejects.toThrow('解密失败')
  })

  it('旧版明文 zpcfg1 仍可兼容导入', async () => {
    const raw = 'zpcfg1:' + JSON.stringify(fullPayload)
    expect(isEncryptedConfigTransfer(raw)).toBe(false)
    expect(await decodeConfigTransfer(raw)).toEqual(fullPayload)
  })

  it('非配置前缀直接拒绝', async () => {
    await expect(decodeConfigTransfer('https://example.com')).rejects.toThrow('不是 ZPlayer 配置二维码')
  })

  it('明文 JSON 损坏报格式错误', async () => {
    await expect(decodeConfigTransfer('zpcfg1:{bad json')).rejects.toThrow('格式损坏')
  })

  it('明文 null 等非法结构按格式错误处理', async () => {
    await expect(decodeConfigTransfer('zpcfg1:null')).rejects.toThrow('配置数据格式损坏')
  })

  it('明文版本不兼容报错', async () => {
    await expect(decodeConfigTransfer('zpcfg1:{"v":2}')).rejects.toThrow('版本不兼容')
  })

  it('isConfigTransferQR 不抛错', () => {
    expect(isConfigTransferQR('zpcfg1:{}')).toBe(true)
    expect(isConfigTransferQR('zpcfg2:{}')).toBe(true)
    expect(isConfigTransferQR('')).toBe(false)
    expect(isEncryptedConfigTransfer('zpcfg1:{}')).toBe(false)
  })
})

describe('config transfer QR：GitHub 后端字段', () => {
  it('github + syncBackend 往返无损且 v 仍为 1', async () => {
    const payload = {
      v: 1 as const,
      github: { token: 'fake-token-value', gistId: 'abc123def45678', syncPassword: 'pw' },
      syncBackend: 'gist' as const,
    }
    const raw = await encodeConfigTransfer(payload)
    expect(raw.startsWith('zpcfg2:')).toBe(true)
    expect(await decodeConfigTransfer(raw)).toEqual(payload)
  })

  it('不带新字段的老 payload 解码后两键为 undefined（向后兼容）', async () => {
    const decoded = await decodeConfigTransfer('zpcfg1:' + JSON.stringify({ v: 1 }))
    expect(decoded.github).toBeUndefined()
    expect(decoded.syncBackend).toBeUndefined()
  })
})

describe('config transfer TV pairing (PIN key)', () => {
  const pairPayload = {
    v: 1 as const,
    webdav: fullPayload.webdav,
    aggregatePlugin: fullPayload.aggregatePlugin,
  }

  it('encode 输出 zpcfg3 且不含明文凭证；正确 PIN 可解回', async () => {
    const raw = await encodeConfigTransferWithPin(pairPayload, '123456')
    expect(raw.startsWith('zpcfg3:')).toBe(true)
    expect(raw).not.toContain('jianguoyun')
    expect(await decodeConfigTransferWithPin(raw, '123456')).toEqual(pairPayload)
  })

  it('错误 PIN 解密失败（报 PIN/篡改统一错误）', async () => {
    const raw = await encodeConfigTransferWithPin(pairPayload, '123456')
    await expect(decodeConfigTransferWithPin(raw, '654321')).rejects.toThrow('PIN 不正确或配置已被篡改')
  })

  it('密文被篡改时拒绝解密', async () => {
    const raw = await encodeConfigTransferWithPin(pairPayload, '123456')
    const tampered = raw.slice(0, -2) + (raw.endsWith('AA') ? 'BB' : 'AA')
    await expect(decodeConfigTransferWithPin(tampered, '123456')).rejects.toThrow('PIN 不正确或配置已被篡改')
  })

  it('拒绝降级：zpcfg1/zpcfg2/非前缀内容不能从配对通道导入', async () => {
    const plain = 'zpcfg1:' + JSON.stringify(pairPayload)
    await expect(decodeConfigTransferWithPin(plain, '123456')).rejects.toThrow('配置格式无效')
    await expect(decodeConfigTransferWithPin('https://evil.example/x', '123456')).rejects.toThrow('配置格式无效')
    await expect(decodeConfigTransferWithPin('', '123456')).rejects.toThrow('配置格式无效')
  })

  it('PIN 格式非法直接拒绝（编码与解码两侧）', async () => {
    await expect(encodeConfigTransferWithPin(pairPayload, '12345')).rejects.toThrow('PIN 格式无效')
    const raw = await encodeConfigTransferWithPin(pairPayload, '123456')
    await expect(decodeConfigTransferWithPin(raw, 'abcdef')).rejects.toThrow('配置格式无效')
  })

  it('decodeConfigTransfer 对 zpcfg3 给出明确指引（不落入「不是配置二维码」）', async () => {
    const raw = await encodeConfigTransferWithPin(pairPayload, '123456')
    await expect(decodeConfigTransfer(raw)).rejects.toThrow('需要配对 PIN')
  })

  it('配对通道使用 300k PBKDF2 迭代（密文声明 iter，解密端自适应）', async () => {
    const raw = await encodeConfigTransferWithPin(pairPayload, '123456')
    const envelope = JSON.parse(raw.slice('zpcfg3:'.length)) as { iter: number }
    expect(envelope.iter).toBe(300_000)
    expect(await decodeConfigTransferWithPin(raw, '123456')).toEqual(pairPayload)
  })
})
