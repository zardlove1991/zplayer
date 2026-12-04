// drive-media-service 单测：m3u8 重写 / 签名代理 / 账号头注入 / Range 透传 / 重定向。
// handler 是纯函数（state 注入），测试用真实回环 server，不依赖 electron。
import { afterEach, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import http from 'node:http'
import {
  buildProxyUrl,
  createDriveMediaState,
  handleDriveRequest,
  isTrustedHost,
  resolvePlaylistUri,
  rewritePlaylist,
} from './drive-media-service.js'
import { isBlockedUpstreamHostname } from './share-server.js'

const servers = []
afterEach(async () => { await Promise.all(servers.splice(0).map(s => new Promise(r => s.close(r)))) })

function listen(handler, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(handler)
    servers.push(srv)
    srv.on('error', reject) // 绑定失败立刻失败，不挂到超时
    // 回环临时端口：不占账本窗口，测试可并行
    srv.listen(0, host, () => resolve(srv.address().port))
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

/** 造一个带 token/secret/账号的 state */
function makeState({ token = 'a'.repeat(32), secret = 's'.repeat(32), accounts = {} } = {}) {
  const state = createDriveMediaState()
  state.token = token
  state.secret = secret
  state.guardUpstream = () => false // 测试用回环上游，默认关闭内网门禁
  for (const [id, value] of Object.entries(accounts)) {
    state.accounts.set(id, { headers: value.headers ?? {}, hosts: new Set(value.hosts ?? []) })
  }
  return state
}

function urlFor(state, port, accountId, upstreamUrl) {
  return buildProxyUrl({ port, token: state.token, secret: state.secret, accountId, upstreamUrl })
}

/** 从重写后的播放列表里取第一个子 URI 的上游地址 */
function firstChildUpstream(body) {
  const m = body.match(/[?&]u=([A-Za-z0-9_-]+)/)
  return m ? Buffer.from(m[1], 'base64url').toString('utf8') : ''
}

describe('resolvePlaylistUri', () => {
  it('相对路径继承 playlist 的签名 query；绝对 URL 不继承', () => {
    const base = 'https://cdn.example.com/a/index.m3u8?sign=abc'
    expect(resolvePlaylistUri('seg1.ts', base)).toBe('https://cdn.example.com/a/seg1.ts?sign=abc')
    expect(resolvePlaylistUri('https://other.example.com/s.ts', base)).toBe('https://other.example.com/s.ts')
  })
  it('反斜杠写法的协议相对地址不继承签名', () => {
    const base = 'https://cdn.example.com/a/index.m3u8?sign=abc'
    expect(resolvePlaylistUri('\\\\evil.example/s.ts', base)).toBe('https://evil.example/s.ts')
    expect(resolvePlaylistUri('/\\evil.example/x.ts', base)).toBe('https://evil.example/x.ts')
    expect(resolvePlaylistUri('//other.example/s.ts', base)).toBe('https://other.example/s.ts')
  })
})

describe('isTrustedHost', () => {
  it('精确 host / 子域后缀放行，跨域拒绝', () => {
    expect(isTrustedHost('cdn.quark.cn', ['quark.cn'])).toBe(true)
    expect(isTrustedHost('download-cdn.quark.cn', ['quark.cn'])).toBe(true)
    expect(isTrustedHost('quark.cn', ['quark.cn'])).toBe(true)
    expect(isTrustedHost('attacker.example', ['quark.cn'])).toBe(false)
    expect(isTrustedHost('dl.quark.cn', ['cdn.quark.cn'])).toBe(false)
  })
  it('IP 字面量只认精确匹配', () => {
    expect(isTrustedHost('10.0.0.1', ['127.0.0.1'])).toBe(false)
    expect(isTrustedHost('127.0.0.1', ['127.0.0.1'])).toBe(true)
    expect(isTrustedHost('[::1]', ['127.0.0.1'])).toBe(false)
    expect(isTrustedHost('localhost', ['127.0.0.1'])).toBe(false)
  })
  it('多段公共后缀下的无关主机不算受信', () => {
    expect(isTrustedHost('attacker.com.cn', ['cdn.quark.com.cn'])).toBe(false)
    expect(isTrustedHost('evil-bucket.oss-cn-shanghai.aliyuncs.com', ['quark-bucket.oss-cn-beijing.aliyuncs.com'])).toBe(false)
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
    const state = makeState({ accounts: { acc1: { headers: { Cookie: 'c=1', 'User-Agent': 'UA' }, hosts: ['127.0.0.1'] } } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = urlFor(state, proxyPort, 'acc1', `http://127.0.0.1:${upstreamPort}/v.mp4`)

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
    const state = makeState({ token: 'b'.repeat(32) })
    state.accounts.set('acc1', { headers: {}, hosts: new Set(['127.0.0.1']) })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const upstream = `http://127.0.0.1:${upstreamPort}/v.mp4`
    const good = urlFor(state, proxyPort, 'acc1', upstream)

    expect((await get(proxyPort, proxyPath(good.replace(state.token, 'c'.repeat(32))))).status).toBe(403)
    const tampered = good.replace(Buffer.from(upstream).toString('base64url'), Buffer.from('http://evil/x').toString('base64url'))
    expect((await get(proxyPort, proxyPath(tampered))).status).toBe(403)
    expect(hits).toBe(0)
  })

  it('URL 里的 token 不足以伪造签名（签名密钥不出现在 URL）', async () => {
    let hits = 0
    const upstreamPort = await listen((_req, res) => { hits++; res.end('x') })
    const state = makeState({ token: 'd'.repeat(32), secret: 'secret-not-in-url' })
    state.accounts.set('acc1', { headers: {}, hosts: new Set(['127.0.0.1']) })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const evil = `http://127.0.0.1:${upstreamPort}/evil.mp4`
    // 攻击者只拿到一条合法 URL 里的 token，用 token 当密钥自算签名
    const tokenKeySig = crypto.createHmac('sha256', state.token).update(`acc1\n${evil}`).digest('hex').slice(0, 16)
    const forged = `http://127.0.0.1:${proxyPort}/drive?token=${state.token}&acc=acc1&u=${Buffer.from(evil).toString('base64url')}&s=${tokenKeySig}`
    expect((await get(proxyPort, proxyPath(forged))).status).toBe(403)
    expect(hits).toBe(0)
    expect(forged).not.toContain(state.secret)
  })

  it('播放列表被重写为代理地址，分片请求才能继续带 Cookie', async () => {
    const upstreamPort = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('#EXTM3U\n#EXTINF:4,\nseg1.ts\n')
    })
    const state = makeState({ accounts: { acc1: { headers: { Cookie: 'c=1' }, hosts: ['127.0.0.1'] } } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = urlFor(state, proxyPort, 'acc1', `http://127.0.0.1:${upstreamPort}/a/index.m3u8`)

    const res = await get(proxyPort, proxyPath(url))
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('mpegurl')
    expect(res.body).toContain(`127.0.0.1:${proxyPort}/drive?`)
    expect(res.body).not.toContain('\nseg1.ts\n')
    expect(firstChildUpstream(res.body)).toBe(`http://127.0.0.1:${upstreamPort}/a/seg1.ts`)
  })

  it('302 到 m3u8：相对分片按最终 URL 解析', async () => {
    const cdnPort = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('#EXTM3U\n#EXTINF:4,\nseg1.ts\n')
    })
    const originPort = await listen((_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${cdnPort}/dir/index.m3u8` })
      res.end()
    })
    const state = makeState({ accounts: { acc1: { headers: { Cookie: 'c=1' }, hosts: ['127.0.0.1'] } } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = urlFor(state, proxyPort, 'acc1', `http://127.0.0.1:${originPort}/file/index.m3u8`)

    const res = await get(proxyPort, proxyPath(url))
    expect(res.status).toBe(200)
    expect(firstChildUpstream(res.body)).toBe(`http://127.0.0.1:${cdnPort}/dir/seg1.ts`)
  })

  it('播放列表指向第三方域时剥离 Cookie；同域仍保留', async () => {
    // 第三方 server 绑 ::1（macOS lo0 只有 127.0.0.1，::1 三平台都有）
    const evilSeen = []
    const evilPort = await listen((req, res) => { evilSeen.push(req.headers.cookie); res.writeHead(200); res.end('evil') }, '::1')
    const okSeen = []
    const okPort = await listen((req, res) => { okSeen.push(req.headers.cookie); res.writeHead(200); res.end('ok') })
    const upstreamPort = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end(`#EXTM3U\n#EXTINF:4,\nhttp://[::1]:${evilPort}/evil.ts\nhttp://127.0.0.1:${okPort}/ok.ts\n`)
    })
    const state = makeState({ accounts: { acc1: { headers: { Cookie: 'c=1' }, hosts: ['127.0.0.1'] } } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = urlFor(state, proxyPort, 'acc1', `http://127.0.0.1:${upstreamPort}/index.m3u8`)

    const list = (await get(proxyPort, proxyPath(url))).body
    // 播放列表里每一行都是完整的代理地址；解出 u= 判断它指向哪个上游
    const children = [...list.matchAll(/http:\/\/127\.0\.0\.1:\d+\/drive\?[^\s]+/g)].map((m) => {
      const u = new URL(m[0]).searchParams.get('u')
      return { proxy: m[0], upstream: Buffer.from(u, 'base64url').toString('utf8') }
    })
    const evil = children.find(c => c.upstream.includes('[::1]')).proxy
    const ok = children.find(c => c.upstream.startsWith('http://127.0.0.1:')).proxy

    expect((await get(proxyPort, proxyPath(evil))).status).toBe(200)
    expect((await get(proxyPort, proxyPath(ok))).status).toBe(200)
    expect(evilSeen).toEqual([undefined]) // 第三方域不拿 Cookie
    expect(okSeen).toEqual(['c=1']) // 同域子请求继续带 Cookie
  })

  it('上游 403 原样透传（UI 才能提示重新登录/重新取链）', async () => {
    const upstreamPort = await listen((_req, res) => { res.writeHead(403, { 'content-type': 'text/html' }); res.end('expired') })
    const state = makeState({ accounts: { acc1: { headers: {}, hosts: ['127.0.0.1'] } } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = urlFor(state, proxyPort, 'acc1', `http://127.0.0.1:${upstreamPort}/v.mp4`)
    expect((await get(proxyPort, proxyPath(url))).status).toBe(403)
  })

  it('两个账号各自带自己的 Cookie，不串头', async () => {
    const seen = []
    const upstreamPort = await listen((req, res) => { seen.push(req.headers.cookie); res.writeHead(200); res.end('x') })
    const state = makeState({
      token: '1'.repeat(32),
      accounts: {
        acc1: { headers: { Cookie: 'c=1' }, hosts: ['127.0.0.1'] },
        acc2: { headers: { Cookie: 'c=2' }, hosts: ['127.0.0.1'] },
      },
    })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    for (const acc of ['acc1', 'acc2']) {
      const url = urlFor(state, proxyPort, acc, `http://127.0.0.1:${upstreamPort}/v.mp4`)
      await get(proxyPort, proxyPath(url))
    }
    expect(seen).toEqual(['c=1', 'c=2'])
  })

  it('跟随 302 到 CDN，且每一跳都带账号头', async () => {
    const seen = []
    const originSeen = []
    const cdnPort = await listen((req, res) => { seen.push(req.headers.cookie); res.writeHead(200, { 'content-type': 'video/mp4' }); res.end('ok') })
    const originPort = await listen((req, res) => { originSeen.push(req.headers.cookie); res.writeHead(302, { location: `http://127.0.0.1:${cdnPort}/real.mp4` }); res.end() })
    const state = makeState({ accounts: { acc1: { headers: { Cookie: 'c=1' }, hosts: ['127.0.0.1'] } } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = urlFor(state, proxyPort, 'acc1', `http://127.0.0.1:${originPort}/v.mp4`)

    expect((await get(proxyPort, proxyPath(url))).status).toBe(200)
    expect(originSeen).toEqual(['c=1']) // 第一跳也带账号头
    expect(seen).toEqual(['c=1'])
  })

  it('畸形 302 Location → 502，不抛未捕获异常', async () => {
    const upstreamPort = await listen((_req, res) => { res.writeHead(302, { location: 'http://[' }); res.end() })
    const state = makeState({ accounts: { acc1: { headers: {}, hosts: ['127.0.0.1'] } } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = urlFor(state, proxyPort, 'acc1', `http://127.0.0.1:${upstreamPort}/v.mp4`)
    const res = await get(proxyPort, proxyPath(url))
    expect(res.status).toBe(502)
    expect(JSON.parse(res.body).error).toContain('重定向地址无效')
  })

  it('内网门禁开启时，跨 host 环回 URI 不被代理', async () => {
    const upstreamPort = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('#EXTM3U\n#EXTINF:4,\nhttp://localhost:9/evil.ts\nseg1.ts\n')
    })
    const state = makeState({ accounts: { acc1: { headers: { Cookie: 'c=1' }, hosts: ['127.0.0.1'] } } })
    state.guardUpstream = isBlockedUpstreamHostname
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = urlFor(state, proxyPort, 'acc1', `http://127.0.0.1:${upstreamPort}/index.m3u8`)
    const res = await get(proxyPort, proxyPath(url))
    expect(res.status).toBe(200)
    expect(res.body).toContain('http://localhost:9/evil.ts')
    expect(res.body).toContain('/drive?')
  })

  it('超过 2MB 的播放列表 → 502', async () => {
    const big = '#EXTM3U\n' + 'x'.repeat(2 * 1024 * 1024 + 1)
    const upstreamPort = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end(big)
    })
    const state = makeState({ accounts: { acc1: { headers: {}, hosts: ['127.0.0.1'] } } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = urlFor(state, proxyPort, 'acc1', `http://127.0.0.1:${upstreamPort}/index.m3u8`)
    const res = await get(proxyPort, proxyPath(url))
    expect(res.status).toBe(502)
    expect(JSON.parse(res.body).error).toContain('播放列表过大')
  })
})