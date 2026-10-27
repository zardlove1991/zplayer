import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { NodeFetchHttpClient, httpProbe, DEFAULT_UA } from '../src/platform/node-fetch-client'

let server: Server
let baseUrl = ''

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    if (u.pathname === '/json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: 1, echo: u.searchParams.get('q') }))
    }
    else if (u.pathname === '/404') { res.writeHead(404); res.end('nope') }
    else if (u.pathname === '/text') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('hello') }
    else if (u.pathname === '/ua') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(req.headers['user-agent'] ?? '')
    }
    else if (u.pathname === '/range') {
      res.writeHead(req.headers.range ? 206 : 200, { 'content-type': 'video/mp4' })
      res.end(Buffer.alloc(1024, 7))
    }
    else { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html></html>') }
  })
  await new Promise<void>(r => server.listen(0, () => r()))
  baseUrl = `http://127.0.0.1:${(server.address() as any).port}`
})

afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()))
})

describe('NodeFetchHttpClient', () => {
  const client = new NodeFetchHttpClient()

  it('非 2xx 不抛错，返回 statusCode（desktop FetchHttpClient 语义对齐）', async () => {
    const res = await client.request<string>({ url: `${baseUrl}/404` })
    expect(res.statusCode).toBe(404)
    expect(res.data).toBe('nope')
  })

  it('JSON 响应预 parse；params 跳过 undefined/null/空串', async () => {
    const res = await client.request<{ ok: number, echo: string }>({
      url: `${baseUrl}/json`,
      params: { q: 'abc', skip1: undefined, skip2: null, skip3: '' },
    })
    expect(res.statusCode).toBe(200)
    expect(res.data.ok).toBe(1)
    expect(res.data.echo).toBe('abc')
  })

  it('默认带桌面 Chrome UA；userAgent 显式覆盖 headers 与默认', async () => {
    const r1 = await client.request<string>({ url: `${baseUrl}/ua` })
    expect(r1.data).toBe(DEFAULT_UA)
    const r2 = await client.request<string>({ url: `${baseUrl}/ua`, headers: { 'User-Agent': 'probe/1' }, userAgent: 'probe/2' })
    expect(r2.data).toBe('probe/2')
  })

  it('文本响应保持 string', async () => {
    const res = await client.request<string>({ url: `${baseUrl}/text` })
    expect(res.data).toBe('hello')
  })
})

describe('httpProbe', () => {
  it('GET + Range: bytes=0-0，返回 status/contentType/latency', async () => {
    const r = await httpProbe(`${baseUrl}/range`)
    expect(r.status).toBe(206)
    expect(r.contentType).toContain('video/mp4')
    expect(r.latencyMs).toBeGreaterThanOrEqual(0)
    expect(r.finalUrl).toContain('/range')
  })
})
