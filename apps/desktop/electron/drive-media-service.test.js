// drive-media-service 单测：m3u8 重写 / 签名代理 / 账号头注入 / Range 透传 / 重定向。
// handler 是纯函数（state 注入），测试用真实回环 server，不依赖 electron。
import { afterEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import {
  buildProxyUrl,
  createDriveMediaState,
  handleDriveRequest,
  resolvePlaylistUri,
  rewritePlaylist,
} from './drive-media-service.js'

const servers = []
afterEach(async () => { await Promise.all(servers.splice(0).map(s => new Promise(r => s.close(r)))) })

function listen(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler)
    servers.push(srv)
    // 回环临时端口：不占账本窗口，测试可并行
    srv.listen(0, '127.0.0.1', () => resolve(srv.address().port))
  })
}

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path, headers }, (res) => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }))
    }).on('error', reject)
  })
}

function proxyPath(url) {
  const u = new URL(url)
  return u.pathname + u.search
}

describe('resolvePlaylistUri', () => {
  it('相对路径继承 playlist 的签名 query；绝对 URL 不继承', () => {
    const base = 'https://cdn.example.com/a/index.m3u8?sign=abc'
    expect(resolvePlaylistUri('seg1.ts', base)).toBe('https://cdn.example.com/a/seg1.ts?sign=abc')
    expect(resolvePlaylistUri('https://other.example.com/s.ts', base)).toBe('https://other.example.com/s.ts')
  })
})

describe('rewritePlaylist', () => {
  it('分片行与 URI="..." 属性都映射到代理，其余标签原样保留', () => {
    const text = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
      '#EXTINF:4.0,',
      'seg1.ts',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="zh",URI="audio.m3u8"',
    ].join('\n')
    const out = rewritePlaylist(text, { baseUrl: 'https://cdn.example.com/a/index.m3u8', toProxyUrl: u => `proxy(${u})` })
    expect(out).toContain('proxy(https://cdn.example.com/a/seg1.ts)')
    expect(out).toContain('URI="proxy(https://cdn.example.com/a/key.bin)"')
    expect(out).toContain('URI="proxy(https://cdn.example.com/a/audio.m3u8)"')
    expect(out).toContain('#EXTINF:4.0,')
  })
})

describe('handleDriveRequest', () => {
  it('注入账号头 + 透传 Range，206 与 Content-Range 原样回传', async () => {
    const seen = []
    const upstreamPort = await listen((req, res) => {
      seen.push(req.headers)
      res.writeHead(206, { 'content-type': 'video/mp4', 'content-range': 'bytes 0-3/100', 'content-length': 4 })
      res.end('abcd')
    })
    const state = createDriveMediaState()
    state.token = 'a'.repeat(32)
    state.accounts.set('acc1', { headers: { Cookie: 'c=1', 'User-Agent': 'UA' } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = buildProxyUrl({ port: proxyPort, token: state.token, accountId: 'acc1', upstreamUrl: `http://127.0.0.1:${upstreamPort}/v.mp4` })

    const res = await get(proxyPort, proxyPath(url), { Range: 'bytes=0-3' })

    expect(res.status).toBe(206)
    expect(res.headers['content-range']).toBe('bytes 0-3/100')
    expect(res.body).toBe('abcd')
    expect(seen[0].cookie).toBe('c=1')
    expect(seen[0].range).toBe('bytes=0-3')
  })

  it('token 错或签名错一律 403，且不请求上游', async () => {
    let hits = 0
    const upstreamPort = await listen((_req, res) => { hits++; res.end('x') })
    const state = createDriveMediaState()
    state.token = 'b'.repeat(32)
    state.accounts.set('acc1', { headers: {} })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const upstream = `http://127.0.0.1:${upstreamPort}/v.mp4`
    const good = buildProxyUrl({ port: proxyPort, token: state.token, accountId: 'acc1', upstreamUrl: upstream })

    expect((await get(proxyPort, proxyPath(good.replace(state.token, 'c'.repeat(32))))).status).toBe(403)
    const tampered = good.replace(Buffer.from(upstream).toString('base64url'), Buffer.from('http://evil/x').toString('base64url'))
    expect((await get(proxyPort, proxyPath(tampered))).status).toBe(403)
    expect(hits).toBe(0)
  })

  it('播放列表被重写为代理地址，分片请求才能继续带 Cookie', async () => {
    const upstreamPort = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('#EXTM3U\n#EXTINF:4,\nseg1.ts\n')
    })
    const state = createDriveMediaState()
    state.token = 'd'.repeat(32)
    state.accounts.set('acc1', { headers: { Cookie: 'c=1' } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = buildProxyUrl({ port: proxyPort, token: state.token, accountId: 'acc1', upstreamUrl: `http://127.0.0.1:${upstreamPort}/a/index.m3u8` })

    const res = await get(proxyPort, proxyPath(url))
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('mpegurl')
    expect(res.body).toContain(`127.0.0.1:${proxyPort}/drive?`)
    expect(res.body).not.toContain('\nseg1.ts\n')
  })

  it('上游 403 原样透传（UI 才能提示重新登录/重新取链）', async () => {
    const upstreamPort = await listen((_req, res) => { res.writeHead(403, { 'content-type': 'text/html' }); res.end('expired') })
    const state = createDriveMediaState()
    state.token = 'f'.repeat(32)
    state.accounts.set('acc1', { headers: {} })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = buildProxyUrl({ port: proxyPort, token: state.token, accountId: 'acc1', upstreamUrl: `http://127.0.0.1:${upstreamPort}/v.mp4` })
    expect((await get(proxyPort, proxyPath(url))).status).toBe(403)
  })

  it('两个账号各自带自己的 Cookie，不串头', async () => {
    const seen = []
    const upstreamPort = await listen((req, res) => { seen.push(req.headers.cookie); res.writeHead(200); res.end('x') })
    const state = createDriveMediaState()
    state.token = '1'.repeat(32)
    state.accounts.set('acc1', { headers: { Cookie: 'c=1' } })
    state.accounts.set('acc2', { headers: { Cookie: 'c=2' } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    for (const acc of ['acc1', 'acc2']) {
      const url = buildProxyUrl({ port: proxyPort, token: state.token, accountId: acc, upstreamUrl: `http://127.0.0.1:${upstreamPort}/v.mp4` })
      await get(proxyPort, proxyPath(url))
    }
    expect(seen).toEqual(['c=1', 'c=2'])
  })

  it('跟随 302 到 CDN，且每一跳都带账号头', async () => {
    const seen = []
    const cdnPort = await listen((req, res) => { seen.push(req.headers.cookie); res.writeHead(200, { 'content-type': 'video/mp4' }); res.end('ok') })
    const originPort = await listen((_req, res) => { res.writeHead(302, { location: `http://127.0.0.1:${cdnPort}/real.mp4` }); res.end() })
    const state = createDriveMediaState()
    state.token = 'e'.repeat(32)
    state.accounts.set('acc1', { headers: { Cookie: 'c=1' } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = buildProxyUrl({ port: proxyPort, token: state.token, accountId: 'acc1', upstreamUrl: `http://127.0.0.1:${originPort}/v.mp4` })

    expect((await get(proxyPort, proxyPath(url))).status).toBe(200)
    expect(seen[0]).toBe('c=1')
  })
})