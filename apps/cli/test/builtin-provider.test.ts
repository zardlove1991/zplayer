import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { canonicalJson, createBuiltinProvider, setBuiltinPackForTest } from '../src/providers/builtin'

afterEach(() => setBuiltinPackForTest(null))

const pack = {
  schemaVersion: 1,
  packVersion: '2026.10.27',
  generatedAt: '2026-10-27T00:00:00.000Z',
  domains: {
    video: [{ id: 'v1', name: 'V1', url: 'https://v1/api.php/provide/vod', type: 't1' }],
    live: [{ id: 'l1', name: 'L1', url: 'https://l1/channels.m3u', type: 'remote' }],
  },
  checksum: '', // 测试包不带真实 checksum
}

describe('builtin provider', () => {
  it('加载合法包', async () => {
    setBuiltinPackForTest(JSON.stringify(pack))
    const provider = createBuiltinProvider()
    const { pack: p, notes } = await provider.load({ refresh: false, timeoutMs: 1000, credentials: {} })
    expect(p.domains.video).toHaveLength(1)
    expect(p.packVersion).toBe('2026.10.27')
    expect(notes).toEqual([])
  })

  it('未注入 define（源码态）→ 空包 + 警告，不抛', async () => {
    setBuiltinPackForTest(null)
    const provider = createBuiltinProvider()
    const { pack: p, notes } = await provider.load({ refresh: false, timeoutMs: 1000, credentials: {} })
    expect(p.domains.video ?? []).toEqual([])
    expect(p.domains.live ?? []).toEqual([])
    expect(notes.join(' ')).toMatch(/内置包/)
  })

  it('坏 JSON → 空包 + 警告', async () => {
    setBuiltinPackForTest('{not json')
    const provider = createBuiltinProvider()
    const { pack: p, notes } = await provider.load({ refresh: false, timeoutMs: 1000, credentials: {} })
    expect(p.domains.video ?? []).toEqual([])
    expect(notes.length).toBeGreaterThan(0)
  })

  it('真实注入包的 checksum 通过（口径与 inject-builtin-pack.mjs 一致）', async () => {
    // 模拟注入脚本：对原始 domains 算 checksum，条目不带 ext/note/enabled 归一字段
    const domains = {
      video: [
        { id: 'v1', name: 'V1', url: 'https://v1/api.php/provide/vod', type: 't1' },
        { id: 'v2', name: 'V2', url: 'https://v2/api.php/provide/vod/?ac=list', type: 't1', enabled: true },
      ],
      live: [{ id: 'l1', name: 'L1', url: 'https://l1/channels.m3u', type: 'remote' }],
    }
    const checksum = createHash('sha256').update(canonicalJson(domains)).digest('hex')
    setBuiltinPackForTest(JSON.stringify({
      schemaVersion: 1,
      packVersion: '2026.10.28',
      generatedAt: '2026-10-28T00:00:00.000Z',
      domains,
      checksum,
    }))
    const provider = createBuiltinProvider()
    const { pack: p, notes } = await provider.load({ refresh: false, timeoutMs: 1000, credentials: {} })
    expect(notes).toEqual([])
    expect(p.domains.video).toHaveLength(2)
    expect(p.domains.live).toHaveLength(1)
  })

  it('checksum 被篡改 → 空包 + 警告', async () => {
    const domains = { video: [{ id: 'v1', name: 'V1', url: 'https://v1/vod', type: 't1' }], live: [] }
    const checksum = createHash('sha256').update(canonicalJson(domains)).digest('hex')
    setBuiltinPackForTest(JSON.stringify({
      ...pack,
      domains: { video: [{ id: 'v1', name: 'V1', url: 'https://v1/CHANGED', type: 't1' }], live: [] },
      checksum,
    }))
    const provider = createBuiltinProvider()
    const { pack: p, notes } = await provider.load({ refresh: false, timeoutMs: 1000, credentials: {} })
    expect(p.domains.video ?? []).toEqual([])
    expect(notes.join(' ')).toMatch(/checksum 不匹配/)
  })

  it('schema 脏条目被丢弃（无 url / 未知 type），计数进 notes', async () => {
    setBuiltinPackForTest(JSON.stringify({
      ...pack,
      domains: {
        video: [
          { id: 'bad', name: 'B', url: '', type: 't1' },
          { id: 'v1', name: 'V1', url: 'https://v1/vod', type: 't9' },
          { id: 'ok', name: 'OK', url: 'https://ok/vod', type: 't0' },
        ],
      },
    }))
    const provider = createBuiltinProvider()
    const { pack: p, notes } = await provider.load({ refresh: false, timeoutMs: 1000, credentials: {} })
    expect(p.domains.video).toHaveLength(1)
    expect(p.domains.video![0].id).toBe('ok')
    expect(notes.join(' ')).toMatch(/丢弃 video 2/)
  })
})
