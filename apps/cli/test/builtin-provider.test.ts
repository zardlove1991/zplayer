import { afterEach, describe, expect, it } from 'vitest'
import { createBuiltinProvider, setBuiltinPackForTest } from '../src/providers/builtin'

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
