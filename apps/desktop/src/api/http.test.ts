import { describe, it, expect, vi, afterEach } from 'vitest'
import { FetchHttpClient } from './http'

afterEach(() => vi.restoreAllMocks())

describe('FetchHttpClient body 编码', () => {
  it('application/x-www-form-urlencoded 时用 URLSearchParams 序列化', async () => {
    let sentBody = ''
    globalThis.fetch = vi.fn(async (url, init) => {
      sentBody = String(init.body)
      return { status: 200, headers: new Headers({ 'content-type': 'text/plain' }), json: async () => ({}), text: async () => '' } as unknown as Response
    })
    const client = new FetchHttpClient()
    await client.post('https://x/s.php', { submit: '', type: 'articlename', s: '斗破苍穹' }, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    expect(sentBody).toBe('submit=&type=articlename&s=%E6%96%97%E7%A0%B4%E8%8B%8D%E7%A9%B9')
  })

  it('默认 JSON 序列化不受影响', async () => {
    let sentBody = ''
    globalThis.fetch = vi.fn(async (url, init) => {
      sentBody = String(init.body)
      return { status: 200, headers: new Headers({ 'content-type': 'text/plain' }), json: async () => ({}), text: async () => '' } as unknown as Response
    })
    const client = new FetchHttpClient()
    await client.post('https://x/api', { a: 1 })
    expect(sentBody).toBe('{"a":1}')
  })
})
