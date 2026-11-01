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
    else if (u.pathname === '/empty-m3u8') { res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }); res.end() }
    else if (u.pathname === '/small-m3u8') {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('#EXTM3U\n#EXTINF:4,\nseg.ts\n')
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

  it('firstChunk 契约：成功读到 body 恒为数组（空 body = 空数组，非 undefined）；内容可解码', async () => {
    const r1 = await httpProbe(`${baseUrl}/empty-m3u8`)
    expect(r1.firstChunk).toBeInstanceOf(Uint8Array)
    expect(r1.firstChunk!.length).toBe(0)
    const r2 = await httpProbe(`${baseUrl}/small-m3u8`, { range: false })
    expect(new TextDecoder().decode(r2.firstChunk!)).toContain('#EXTM3U')
  })
})
