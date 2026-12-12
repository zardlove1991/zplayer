// apps/desktop/electron/share-server.test.js
// 海报墙局域网分享服务：纯函数层（payload 规范化 / m3u8 代理改写 / token 比较）+
// createShareServer 路由级集成（临时端口 + 注入上游 fetch，真 HTTP 往返）。
// 依赖 electron 的模块面（ipc-fetch-service / cache-downloader）只 import 不调用，
// 与 ipc-fetch-service.test.js 同一测试姿势。

import http from 'node:http'
import { describe, it, expect, afterAll } from 'vitest'
import {
  isPrivateIpv4,
  lanAddresses,
  safeTokenEqual,
  toProxyUrl,
  resolveHttpUrl,
  rewriteM3u8ToProxy,
  looksLikeM3u8,
  normalizeSharePayload,
  capNovelContent,
  isReservedIpv4,
  isReservedIpv6,
  isBlockedUpstreamHostname,
  createShareServer,
} from './share-server.js'

describe('isPrivateIpv4 / lanAddresses', () => {
  it('RFC1918 私有网段判定', () => {
    expect(isPrivateIpv4('192.168.1.5')).toBe(true)
    expect(isPrivateIpv4('10.0.0.2')).toBe(true)
    expect(isPrivateIpv4('172.16.0.1')).toBe(true)
    expect(isPrivateIpv4('172.31.255.255')).toBe(true)
    expect(isPrivateIpv4('172.32.0.1')).toBe(false)
    expect(isPrivateIpv4('8.8.8.8')).toBe(false)
  })

  it('lanAddresses 返回 IPv4 字符串数组', () => {
    const list = lanAddresses()
    expect(Array.isArray(list)).toBe(true)
    for (const ip of list) expect(ip).toMatch(/^\d+\.\d+\.\d+\.\d+$/)
  })
})

describe('safeTokenEqual（timingSafe 比较）', () => {
  it('相同 token true，不同 false，长度不等 false', () => {
    expect(safeTokenEqual('a'.repeat(32), 'a'.repeat(32))).toBe(true)
    expect(safeTokenEqual('a'.repeat(32), 'b'.repeat(32))).toBe(false)
    expect(safeTokenEqual('a'.repeat(31), 'a'.repeat(32))).toBe(false)
  })

  it('非字符串一律 false', () => {
    expect(safeTokenEqual(undefined, 'a'.repeat(32))).toBe(false)
    expect(safeTokenEqual(null, 'a'.repeat(32))).toBe(false)
    expect(safeTokenEqual(123, 'a'.repeat(32))).toBe(false)
    expect(safeTokenEqual('a'.repeat(32), undefined)).toBe(false)
  })
})

describe('toProxyUrl / resolveHttpUrl', () => {
  const token = 'a'.repeat(32)

  it('toProxyUrl 是同源相对路径 + token + encodeURIComponent', () => {
    expect(toProxyUrl('https://cdn.x.com/a/b.ts?sign=1&x=2', token))
      .toBe(`/stream?token=${token}&u=${encodeURIComponent('https://cdn.x.com/a/b.ts?sign=1&x=2')}`)
  })

  it('resolveHttpUrl：相对 → 绝对、绝对原样、data:/解析失败 → null', () => {
    expect(resolveHttpUrl('seg-1.ts', 'https://cdn.x.com/dir/list.m3u8')).toBe('https://cdn.x.com/dir/seg-1.ts')
    expect(resolveHttpUrl('../up/x.ts', 'https://cdn.x.com/dir/sub/list.m3u8')).toBe('https://cdn.x.com/dir/up/x.ts')
    expect(resolveHttpUrl('https://other.com/a.ts', 'https://cdn.x.com/list.m3u8')).toBe('https://other.com/a.ts')
    expect(resolveHttpUrl('data:text/plain,hello', 'https://cdn.x.com/list.m3u8')).toBe(null)
    // 空 host 的特殊 scheme 绝对 URL 解析失败 → null（注意 '::::' 是合法相对路径，不在其列）
    expect(resolveHttpUrl('http://', 'https://cdn.x.com/list.m3u8')).toBe(null)
  })
})

describe('rewriteM3u8ToProxy（m3u8 逐行代理改写）', () => {
  const token = 'a'.repeat(32)
  const playlist = 'https://cdn.x.com/dir/list.m3u8'
  const proxied = u => `/stream?token=${token}&u=${encodeURIComponent(u)}`

  it('media playlist：相对段/绝对段/KEY/MAP URI 全改写，注释与 data: 不动', () => {
    const src = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:10',
      '#EXTINF:9.5,',
      'seg-1.ts',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x1234',
      'https://other.com/abs-seg.ts',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXTINF:9.5,',
      'data:text/plain,hello',
      '#EXT-X-ENDLIST',
    ].join('\n')
    const out = rewriteM3u8ToProxy(src, { playlistUrl: playlist, token })
    const lines = out.split('\n')
    expect(lines[0]).toBe('#EXTM3U')
    expect(lines[3]).toBe(proxied('https://cdn.x.com/dir/seg-1.ts'))
    expect(lines[4]).toBe(`#EXT-X-KEY:METHOD=AES-128,URI="${proxied('https://cdn.x.com/dir/key.bin')}",IV=0x1234`)
    expect(lines[5]).toBe(proxied('https://other.com/abs-seg.ts'))
    expect(lines[6]).toBe(`#EXT-X-MAP:URI="${proxied('https://cdn.x.com/dir/init.mp4')}"`)
    expect(lines[8]).toBe('data:text/plain,hello')
    expect(lines[9]).toBe('#EXT-X-ENDLIST')
  })

  it('master playlist：variant 的 URI 属性改写，相对解析按 playlist 所在目录', () => {
    const src = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=1280000,RESOLUTION=720x480',
      'v0/smart.m3u8',
      '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=90000,URI="iframe.m3u8"',
    ].join('\n')
    const out = rewriteM3u8ToProxy(src, { playlistUrl: playlist, token })
    expect(out.split('\n')[2]).toBe(proxied('https://cdn.x.com/dir/v0/smart.m3u8'))
    expect(out.split('\n')[3]).toBe(`#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=90000,URI="${proxied('https://cdn.x.com/dir/iframe.m3u8')}"`)
  })
})

describe('looksLikeM3u8（类型头嗅探）', () => {
  it('Content-Type / URL 路径双判定', () => {
    expect(looksLikeM3u8('https://x.com/a/list', 'application/vnd.apple.mpegurl')).toBe(true)
    expect(looksLikeM3u8('https://x.com/a/list.m3u8?sign=1', '')).toBe(true)
    expect(looksLikeM3u8('https://x.com/a/seg.ts', 'video/mp2t')).toBe(false)
    expect(looksLikeM3u8('https://x.com/a/seg.ts', '')).toBe(false)
  })
})

describe('normalizeSharePayload（分享 payload 规范化，多 kind）', () => {
  const good = {
    title: '  斗破苍穹  ',
    sourceName: ' 量子资源 ',
    currentIndex: 1,
    episodes: [
      { name: ' 第1集 ', url: 'https://cdn.x.com/1.m3u8' },
      { url: 'http://cdn.x.com/2.m3u8' },
    ],
  }

  it('合法 payload：trim / 缺名兜底空串 / currentIndex 保留 / 缺 kind 按 video 兼容', () => {
    const r = normalizeSharePayload(good)
    expect(r.ok).toBe(true)
    expect(r.value.kind).toBe('video')
    expect(r.value.title).toBe('斗破苍穹')
    expect(r.value.sourceName).toBe('量子资源')
    expect(r.value.currentIndex).toBe(1) // 范围内原样保留
    expect(r.value.items[0]).toEqual({ name: '第1集', url: 'https://cdn.x.com/1.m3u8' })
    expect(r.value.items[1].name).toBe('')
  })

  it('currentIndex 越界夹取 / 缺省 0', () => {
    // 2 集的列表 currentIndex=2 → 夹到最后一集
    expect(normalizeSharePayload({ ...good, currentIndex: 99 }).value.currentIndex).toBe(1)
    expect(normalizeSharePayload({ ...good, currentIndex: 2 }).value.currentIndex).toBe(1)
    expect(normalizeSharePayload({ ...good, currentIndex: -5 }).value.currentIndex).toBe(0)
    expect(normalizeSharePayload({ episodes: good.episodes }).value.currentIndex).toBe(0)
  })

  it('空/非对象/无剧集/坏地址全部拒绝', () => {
    expect(normalizeSharePayload(null).ok).toBe(false)
    expect(normalizeSharePayload('x').ok).toBe(false)
    expect(normalizeSharePayload({}).ok).toBe(false)
    expect(normalizeSharePayload({ episodes: [] }).ok).toBe(false)
    expect(normalizeSharePayload({ episodes: [{ url: 'ftp://x.com/a' }] }).ok).toBe(false)
    expect(normalizeSharePayload({ episodes: [{ url: 'javascript:alert(1)' }] }).ok).toBe(false)
    expect(normalizeSharePayload({ episodes: [{ url: 'https://x.com/' + 'a'.repeat(5000) }] }).ok).toBe(false)
  })

  it('kind 白名单：video/music/novel 之外拒绝；新契约 items 字段入册', () => {
    expect(normalizeSharePayload({ kind: 'movie', items: [{ name: 'a', url: 'https://x.com/a.mp4' }] }).ok).toBe(false)
    const r = normalizeSharePayload({ kind: 'music', title: '歌单', items: [{ name: 'a' }] })
    expect(r.ok).toBe(true)
    expect(r.value.kind).toBe('music')
    expect(r.value.items).toHaveLength(1)
  })

  it('music：条目可缺地址（点播时渲染层解析）；给了地址必须 http(s) 且过内网门禁', () => {
    const r = normalizeSharePayload({ kind: 'music', items: [{ name: '歌' }, { name: '歌2', url: 'https://x.com/b.mp3' }] })
    expect(r.ok).toBe(true)
    expect(r.value.items[0]).toEqual({ name: '歌' })
    expect(r.value.items[1]).toEqual({ name: '歌2', url: 'https://x.com/b.mp3' })
    expect(normalizeSharePayload({ kind: 'music', items: [{ url: 'ftp://x.com/a' }] }).ok).toBe(false)
    expect(normalizeSharePayload({ kind: 'music', items: [{ url: 'http://127.0.0.1:1/a.mp3' }] }).error).toContain('本机或内网')
  })

  it('novel：url 可为不透明 chapterId 原样透传；http(s) 章节页仍过内网门禁；coverUrl 只收 http(s)', () => {
    const r = normalizeSharePayload({ kind: 'novel', items: [{ name: '章1', url: 'chapter-id-1' }] })
    expect(r.ok).toBe(true)
    expect(r.value.items[0]).toEqual({ name: '章1', url: 'chapter-id-1' })
    expect(normalizeSharePayload({ kind: 'novel', items: [{ url: 'http://192.168.1.5/ch/1' }] }).error).toContain('本机或内网')
    const withCover = normalizeSharePayload({ kind: 'music', coverUrl: 'https://x.com/c.jpg ', items: [{ name: 'a' }] })
    expect(withCover.value.coverUrl).toBe('https://x.com/c.jpg')
    expect(normalizeSharePayload({ kind: 'music', coverUrl: 'javascript:alert(1)', items: [{ name: 'a' }] }).value.coverUrl).toBe('')
  })
})

describe('capNovelContent（正文 512KB 上限，UTF-8 字节口径）', () => {
  it('上限内原样透传', () => {
    expect(capNovelContent('abc')).toEqual({ content: 'abc', truncated: false })
    expect(capNovelContent('')).toEqual({ content: '', truncated: false })
  })

  it('超限按字节截断：多字节尾序列回退不产生坏字，ASCII 恰好 512K 字符', () => {
    const cjk = capNovelContent('中'.repeat(400_000)) // ~1.15MB
    expect(cjk.truncated).toBe(true)
    expect(Buffer.byteLength(cjk.content, 'utf8')).toBeLessThanOrEqual(512 * 1024)
    expect(cjk.content.endsWith('中')).toBe(true) // 切在完整字符边界
    expect(cjk.content.includes('\uFFFD')).toBe(false) // 无坏尾
    const ascii = capNovelContent('a'.repeat(600_000))
    expect(ascii.truncated).toBe(true)
    expect(ascii.content).toHaveLength(512 * 1024)
  })
})

describe('上游 host 门禁（环回/私有/保留地址拒绝）', () => {
  it('isReservedIpv4：环回/私网/CGNAT/链路本地/组播全拒，公网放行，畸形按拒', () => {
    for (const ip of ['127.0.0.1', '127.8.8.8', '10.1.2.3', '192.168.1.1', '172.16.0.1', '172.31.1.1', '169.254.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '240.0.0.1', '255.255.255.255', '192.0.2.1', '198.18.0.1', '203.0.113.9']) {
      expect(isReservedIpv4(ip), ip).toBe(true)
    }
    for (const ip of ['8.8.8.8', '1.2.3.4', '172.32.0.1', '100.63.255.255', '198.20.0.1', '198.51.101.1', '203.0.114.1']) {
      expect(isReservedIpv4(ip), ip).toBe(false)
    }
    expect(isReservedIpv4('999.1.1.1')).toBe(true)
    expect(isReservedIpv4('not-an-ip')).toBe(true)
  })

  it('isReservedIpv6：环回/未指定/链路本地/ULA/IPv4-mapped 拒，公网放行', () => {
    expect(isReservedIpv6('::1')).toBe(true)
    expect(isReservedIpv6('::')).toBe(true)
    expect(isReservedIpv6('fe80::1')).toBe(true)
    expect(isReservedIpv6('fdb2:1234::1')).toBe(true)
    expect(isReservedIpv6('::ffff:127.0.0.1')).toBe(true)
    expect(isReservedIpv6('::ffff:8.8.8.8')).toBe(false)
    expect(isReservedIpv6('2606:4700::1')).toBe(false)
  })

  it('isBlockedUpstreamHostname：localhost 名与 IP 字面量拒，公网域名放行（域名解析复查在请求时）', () => {
    expect(isBlockedUpstreamHostname('localhost')).toBe(true)
    expect(isBlockedUpstreamHostname('a.localhost')).toBe(true)
    expect(isBlockedUpstreamHostname('127.0.0.1')).toBe(true)
    expect(isBlockedUpstreamHostname('[::1]')).toBe(true)
    expect(isBlockedUpstreamHostname('cdn.example.com')).toBe(false)
  })

  it('normalizeSharePayload：集数指向环回/内网字面量在登记时即拒', () => {
    expect(normalizeSharePayload({ episodes: [{ url: 'http://127.0.0.1:29010/media' }] }).error).toContain('本机或内网')
    expect(normalizeSharePayload({ episodes: [{ url: 'http://192.168.1.5/x.m3u8' }] }).error).toContain('本机或内网')
    expect(normalizeSharePayload({ episodes: [{ url: 'http://localhost/x.m3u8' }] }).error).toContain('本机或内网')
  })
})

describe('createShareServer（临时端口 + 注入上游 fetch 的路由集成）', () => {
  const upstreamCalls = []
  const m3u8Body = [
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:10',
    '#EXTINF:9.5,',
    'seg-1.ts',
    '#EXT-X-ENDLIST',
  ].join('\n')
  /** requestResolve 收到的转发 payload（转发契约断言用） */
  const forwardLog = []
  /** 渲染层解析桥的回传内容（用例内可改写，模拟不同 kind 的 resolver 返回） */
  let rendererReply = { url: 'https://cdn.x.com/dir/resolved.m3u8?sign=xyz' }

  const server = createShareServer({
    port: 0,
    resolveLanAddresses: () => ['127.0.0.1'],
    // 假域名（cdn.x.com）不撞真 DNS：一律解析成公网地址放行
    resolveHostname: async () => [{ address: '93.184.216.34', family: 4 }],
    resolveTimeoutMs: 300,
    // 非直链条目（播放页形态/缺地址）→ 立即回真实地址（模拟渲染层解析桥）
    requestResolve: (request) => {
      forwardLog.push(request)
      if (request.epIndex === 4) return // 永不回传 → 超时分支
      server.onResolveResult(request.reqId, rendererReply)
    },
    fetchUpstream: (url, init) => {
      upstreamCalls.push({ url, init })
      if (url.endsWith('list.m3u8')) {
        return Promise.resolve(new Response(m3u8Body, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }))
      }
      return Promise.resolve(new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 206,
        headers: { 'Content-Type': 'video/mp2t', 'Content-Range': 'bytes 0-3/100', 'Accept-Ranges': 'bytes' },
      }))
    },
  })
  const token = server.token // 服务每次拉起随机生成，断言一律取实例值
  let shareUrl = ''
  let musicUrl = ''

  afterAll(() => server.stop())

  it('prepare：规范化入册并返回带 token 的选集页链接（新契约 kind+items）', async () => {
    await server.start()
    const r = server.prepare({
      kind: 'video',
      title: '测试剧',
      sourceName: '测试源',
      currentIndex: 1,
      items: [
        { name: '第1集', url: 'https://cdn.x.com/dir/1.m3u8' },
        { name: '第2集', url: 'https://cdn.x.com/dir/list.m3u8' },
        { name: '第3集', url: 'https://cdn.x.com/dir/3.mp4' },
        { name: '第4集', url: 'https://cms.x.com/share/4532bc' },
        { name: '第5集', url: 'https://cms.x.com/share/unresolvable' },
      ],
    })
    expect(r.ok).toBe(true)
    expect(r.id).toMatch(/^[0-9a-f]{8}$/)
    expect(r.url).toBe(`http://127.0.0.1:${server.port}/watch/${r.id}?token=${token}`)
    shareUrl = r.url
  })

  it('prepare：旧版渲染层 payload（episodes 字段、缺 kind）按 video 兼容入册', () => {
    const legacy = server.prepare({ title: '旧payload', episodes: [{ name: '第1集', url: 'https://cdn.x.com/old.m3u8' }] })
    expect(legacy.ok).toBe(true)
    expect(legacy.url).toContain(`/watch/${legacy.id}?token=${token}`)
  })

  it('prepare：坏 payload 与空网段拒绝；未启动的实例防御性拒绝', () => {
    expect(server.prepare({ episodes: [] }).ok).toBe(false)
  })

  it('prepare：空网段（无局域网地址）拒绝', async () => {
    const offline = createShareServer({ port: 0, resolveLanAddresses: () => [] })
    await offline.start()
    expect(offline.prepare({ episodes: [{ url: 'https://x.com/a' }] }).ok).toBe(false)
    offline.stop()
  })

  it('prepare：未启动的实例防御性拒绝（端口 0 死链不外泄）', () => {
    const cold = createShareServer({ port: 0, resolveLanAddresses: () => ['127.0.0.1'] })
    const r = cold.prepare({ episodes: [{ url: 'https://x.com/a' }] })
    expect(r.ok).toBe(false)
  })

  it('stream：上游响应体中断 → 500 兜底且服务存活（unhandledRejection 击穿主进程的回归锁）', async () => {
    const boom = createShareServer({
      port: 0,
      resolveLanAddresses: () => ['127.0.0.1'],
      resolveHostname: async () => [{ address: '93.184.216.34', family: 4 }],
      // 模拟 fetch 响应头已到、读 body 时上游重置（客户端断连 abort 同路径）
      fetchUpstream: () => Promise.resolve({
        status: 200,
        url: '',
        headers: { get: () => 'application/vnd.apple.mpegurl' },
        arrayBuffer: () => Promise.reject(new Error('mid-body reset')),
        body: null,
      }),
    })
    await boom.start()
    await boom.prepare({ episodes: [{ url: 'https://cdn.x.com/dir/list.m3u8' }] })
    const res = await fetch(`http://127.0.0.1:${boom.port}/stream?token=${boom.token}&u=${encodeURIComponent('https://cdn.x.com/dir/list.m3u8')}`)
    expect(res.status).toBe(500)
    const health = await fetch(`http://127.0.0.1:${boom.port}/health?token=${boom.token}`)
    expect(health.status).toBe(200)
    boom.stop()
  })

  it('无 token / 错 token 一律 403，上游 fetch 不发起', async () => {
    const callsBefore = upstreamCalls.length
    const res = await fetch(`http://127.0.0.1:${server.port}/health`)
    expect(res.status).toBe(403)
    const res2 = await fetch(`${shareUrl.replace(/token=.+$/, 'token=' + 'd'.repeat(32))}`)
    expect(res2.status).toBe(403)
    expect(upstreamCalls.length).toBe(callsBefore)
  })

  it('watch 页：200 HTML，模板注入 cfg（episodesUrl / hlsSrc / current）', async () => {
    const res = await fetch(shareUrl)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    const html = await res.text()
    expect(html).toContain('window.__SHARE__')
    expect(html).toContain(`/api/episodes/${shareUrl.split('/watch/')[1].split('?')[0]}?token=${token}`)
    expect(html).toContain('current":1')
    // 未知 id → 404 过期页
    const miss = await fetch(shareUrl.replace(/\/watch\/[0-9a-f]{8}/, '/watch/00000000'))
    expect(miss.status).toBe(404)
    expect(await miss.text()).toContain('分享不存在')
  })

  it('api/episodes：JSON 集数列表只含 index/name（地址按需经 /api/resolve 解析）', async () => {
    const id = shareUrl.split('/watch/')[1].split('?')[0]
    const res = await fetch(`http://127.0.0.1:${server.port}/api/episodes/${id}?token=${token}`)
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.title).toBe('测试剧')
    expect(data.currentIndex).toBe(1)
    expect(data.episodes[0]).toEqual({ index: 0, name: '第1集' })
    expect(data.episodes).toHaveLength(5)
  })

  it('api/resolve：直链集数立即回代理地址 + type 按上游 url 判定（带 sign 的 m3u8 = hls 回归锁）', async () => {
    const id = shareUrl.split('/watch/')[1].split('?')[0]
    const res = await fetch(`http://127.0.0.1:${server.port}/api/resolve?token=${token}&share=${id}&ep=0`)
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.url).toBe(toProxyUrl('https://cdn.x.com/dir/1.m3u8', token))
    expect(data.type).toBe('hls')
    const mp4 = await (await fetch(`http://127.0.0.1:${server.port}/api/resolve?token=${token}&share=${id}&ep=2`)).json()
    expect(mp4.type).toBe('direct')
  })

  it('api/resolve：播放页形态走渲染层解析桥，回真实地址的代理 + type', async () => {
    const id = shareUrl.split('/watch/')[1].split('?')[0]
    const res = await fetch(`http://127.0.0.1:${server.port}/api/resolve?token=${token}&share=${id}&ep=3`)
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.url).toBe(toProxyUrl('https://cdn.x.com/dir/resolved.m3u8?sign=xyz', token))
    expect(data.type).toBe('hls')
  })

  it('api/resolve：渲染层不回传 → 超时 502 + 语义化原因', async () => {
    const id = shareUrl.split('/watch/')[1].split('?')[0]
    const res = await fetch(`http://127.0.0.1:${server.port}/api/resolve?token=${token}&share=${id}&ep=4`)
    expect(res.status).toBe(502)
    expect((await res.json()).error).toContain('超时')
  })

  it('api/resolve：未知分享 404', async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/resolve?token=${token}&share=00000000&ep=0`)
    expect(res.status).toBe(404)
  })

  it('api/resolve：转发渲染层的 payload 恰为 {reqId, shareId, epIndex}，不再携带 rawUrl（跨端契约锁）', async () => {
    const id = shareUrl.split('/watch/')[1].split('?')[0]
    forwardLog.length = 0
    await fetch(`http://127.0.0.1:${server.port}/api/resolve?token=${token}&share=${id}&ep=3`)
    expect(forwardLog).toHaveLength(1)
    expect(Object.keys(forwardLog[0]).sort()).toEqual(['epIndex', 'reqId', 'shareId'])
    expect(forwardLog[0].shareId).toBe(id)
    expect(forwardLog[0].epIndex).toBe(3)
    expect(forwardLog[0].reqId).toMatch(/^[0-9a-f]{16}$/)
  })

  it('api/content：video 分享拒绝（novel 专用路由）', async () => {
    const id = shareUrl.split('/watch/')[1].split('?')[0]
    const res = await fetch(`http://127.0.0.1:${server.port}/api/content?token=${token}&share=${id}&ep=0`)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('正文')
  })

  it('prepare：music kind → /music/ 页链接；页面含 audio 与 resolveUrl，封面透传 cfg', async () => {
    const r = server.prepare({
      kind: 'music',
      title: '测试歌单',
      sourceName: '测试音源',
      coverUrl: 'https://cdn.x.com/cover.jpg',
      currentIndex: 0,
      items: [{ name: '歌曲A' }, { name: '歌曲B', url: 'https://cdn.x.com/b.m3u8' }],
    })
    expect(r.ok).toBe(true)
    expect(r.url).toBe(`http://127.0.0.1:${server.port}/music/${r.id}?token=${token}`)
    musicUrl = r.url
    const res = await fetch(musicUrl)
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('<audio id="audio"')
    expect(html).toContain(`/api/resolve?token=${token}&share=${r.id}`)
    expect(html).toContain('cover.jpg')
    // 路径只是入口别名：/watch/ 打开音乐分享同样出音乐页（按 share.kind 分派）
    const aliased = await fetch(`http://127.0.0.1:${server.port}/watch/${r.id}?token=${token}`)
    expect(await aliased.text()).toContain('<audio id="audio"')
  })

  it('api/resolve：music 缺地址条目转发渲染层（mp3 回 direct）；带 .m3u8 的走直链快路径', async () => {
    const mid = musicUrl.split('/music/')[1].split('?')[0]
    rendererReply = { url: 'https://cdn.x.com/song-a.mp3' }
    const res = await fetch(`http://127.0.0.1:${server.port}/api/resolve?token=${token}&share=${mid}&ep=0`)
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.url).toBe(toProxyUrl('https://cdn.x.com/song-a.mp3', token))
    expect(data.type).toBe('direct')
    rendererReply = { url: 'https://cdn.x.com/dir/resolved.m3u8?sign=xyz' } // 恢复默认回传
    const fast = await (await fetch(`http://127.0.0.1:${server.port}/api/resolve?token=${token}&share=${mid}&ep=1`)).json()
    expect(fast.url).toBe(toProxyUrl('https://cdn.x.com/b.m3u8', token))
    expect(fast.type).toBe('hls')
  })

  it('stream：m3u8 上游被逐行改写（相对段 → 绝对化代理路径），UA/Referer 注入', async () => {
    const upstream = 'https://cdn.x.com/dir/list.m3u8'
    const res = await fetch(`http://127.0.0.1:${server.port}/stream?token=${token}&u=${encodeURIComponent(upstream)}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('mpegurl')
    const text = await res.text()
    expect(text).toContain(`/stream?token=${token}&u=${encodeURIComponent('https://cdn.x.com/dir/seg-1.ts')}`)
    expect(text).toContain('#EXT-X-ENDLIST')
    const call = upstreamCalls.find(c => c.url === upstream)
    expect(call.init.headers['User-Agent']).toContain('Mozilla/5.0')
    expect(call.init.headers.Referer).toContain('cdn.x.com')
  })

  it('stream：媒体段双向透传（206 + Range 转发 + Content-Range 回传）', async () => {
    const upstream = 'https://cdn.x.com/dir/seg-2.ts'
    const res = await fetch(`http://127.0.0.1:${server.port}/stream?token=${token}&u=${encodeURIComponent(upstream)}`, {
      headers: { Range: 'bytes=0-3' },
    })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe('bytes 0-3/100')
    const body = new Uint8Array(await res.arrayBuffer())
    expect([...body]).toEqual([1, 2, 3, 4])
    const call = upstreamCalls.find(c => c.url === upstream)
    expect(call.init.headers.Range).toBe('bytes=0-3')
  })

  it('stream：上游非 http 协议拒绝', async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/stream?token=${token}&u=${encodeURIComponent('file:///etc/passwd')}`)
    expect(res.status).toBe(400)
  })

  it('stream：环回/内网/localhost 上游被门禁拒绝，且不发起上游请求', async () => {
    const callsBefore = upstreamCalls.length
    for (const bad of ['http://127.0.0.1:29010/media', 'http://192.168.1.1/x.m3u8', 'http://10.0.0.2/a.ts', 'http://localhost/x', 'http://[::1]/x']) {
      const res = await fetch(`http://127.0.0.1:${server.port}/stream?token=${token}&u=${encodeURIComponent(bad)}`)
      expect(res.status, bad).toBe(400)
      expect(await res.text()).toContain('不允许')
    }
    expect(upstreamCalls.length).toBe(callsBefore)
  })

  it('stream：域名解析到内网地址同样拒绝（DNS rebinding 前置挡板）', async () => {
    const gated = createShareServer({
      port: 0,
      resolveLanAddresses: () => ['127.0.0.1'],
      resolveHostname: async () => [{ address: '10.0.0.9', family: 4 }],
      fetchUpstream: () => Promise.resolve(new Response('#EXTM3U', { status: 200 })),
    })
    await gated.start()
    const res = await fetch(`http://127.0.0.1:${gated.port}/stream?token=${gated.token}&u=${encodeURIComponent('https://evil.example/x.ts')}`)
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('不允许')
    gated.stop()
  })

  it('stream：上游重定向落点指向内网 → 400 且不回传内容', async () => {
    const redirector = createShareServer({
      port: 0,
      resolveLanAddresses: () => ['127.0.0.1'],
      resolveHostname: async () => [{ address: '93.184.216.34', family: 4 }],
      // 模拟 fetch redirect:follow 后拿到的是内网落点响应（url 已变为 192.168.x）
      fetchUpstream: () => Promise.resolve({
        status: 200,
        url: 'http://192.168.1.1/admin',
        headers: { get: () => 'text/html' },
        arrayBuffer: () => Promise.resolve(new TextEncoder().encode('<html>router admin</html>').buffer),
        body: null,
      }),
    })
    await redirector.start()
    const res = await fetch(`http://127.0.0.1:${redirector.port}/stream?token=${redirector.token}&u=${encodeURIComponent('https://public.example/x.ts')}`)
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('不允许')
    redirector.stop()
  })

  it('stream：无后缀清单（ffzy share/<hex> 形态，非 mpegurl 头）被首块嗅探改写', async () => {
    const noExt = createShareServer({
      port: 0,
      resolveLanAddresses: () => ['127.0.0.1'],
      resolveHostname: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchUpstream: () => Promise.resolve(new Response(
        '#EXTM3U\n#EXTINF:9.5,\nhttps://cdn.x.com/dir/seg-9.ts\n#EXT-X-ENDLIST',
        { status: 200, headers: { 'Content-Type': 'application/octet-stream' } },
      )),
    })
    await noExt.start()
    const res = await fetch(`http://127.0.0.1:${noExt.port}/stream?token=${noExt.token}&u=${encodeURIComponent('https://cdn.x.com/share/4532bc679af69697727b802372e55c7f')}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('mpegurl')
    const text = await res.text()
    expect(text).toContain(`/stream?token=${noExt.token}&u=${encodeURIComponent('https://cdn.x.com/dir/seg-9.ts')}`)
    noExt.stop()
  })

  it('stream：真二进制段首字节 0x47 不会被误嗅探为清单，且字节原样透传', async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/stream?token=${token}&u=${encodeURIComponent('https://cdn.x.com/dir/seg-2.ts')}`)
    const body = new Uint8Array(await res.arrayBuffer())
    expect(res.status).toBe(206)
    expect([...body]).toEqual([1, 2, 3, 4])
  })

  it('stop 后端口不再服务', async () => {
    const oneOff = createShareServer({ port: 0, resolveLanAddresses: () => ['127.0.0.1'] })
    await oneOff.start()
    const port = oneOff.port
    oneOff.stop()
    await expect(async () => {
      await fetch(`http://127.0.0.1:${port}/health?token=${token}`)
    }).rejects.toThrow()
  })
})

describe('novel 分享（/api/content 正文路由 + 页面 + 上限）', () => {
  const novelServer = createShareServer({
    port: 0,
    resolveLanAddresses: () => ['127.0.0.1'],
    resolveTimeoutMs: 300,
    // 模拟小说渲染层 resolver：ep0 回正文；ep1 回 error；ep2 永不回传（超时）；
    // ep3 回超长正文；ep4 误回 url（类型不符）
    requestResolve: (request) => {
      if (request.epIndex === 2) return
      if (request.epIndex === 1) {
        novelServer.onResolveResult(request.reqId, { error: '桌面端解析失败' })
        return
      }
      if (request.epIndex === 3) {
        novelServer.onResolveResult(request.reqId, { content: '中'.repeat(400_000) })
        return
      }
      if (request.epIndex === 4) {
        novelServer.onResolveResult(request.reqId, { url: 'https://cdn.x.com/x.m3u8' })
        return
      }
      novelServer.onResolveResult(request.reqId, { content: '第一段\n第二段' })
    },
  })
  const token = novelServer.token
  let readUrl = ''

  afterAll(() => novelServer.stop())

  it('prepare：novel kind（chapterId 形态地址）→ /read/ 页链接', async () => {
    await novelServer.start()
    const r = novelServer.prepare({
      kind: 'novel',
      title: '测试书',
      sourceName: '测试书源',
      currentIndex: 0,
      items: [
        { name: '第一章', url: 'chapter-id-1' },
        { name: '第二章', url: 'chapter-id-2' },
        { name: '第三章', url: 'chapter-id-3' },
        { name: '第四章', url: 'chapter-id-4' },
        { name: '第五章', url: 'chapter-id-5' },
      ],
    })
    expect(r.ok).toBe(true)
    expect(r.url).toBe(`http://127.0.0.1:${novelServer.port}/read/${r.id}?token=${token}`)
    readUrl = r.url
  })

  it('novel 页：200 HTML，含 contentUrl 与纯文本分段渲染脚本（无 innerHTML 注入正文路径）', async () => {
    const res = await fetch(readUrl)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    const html = await res.text()
    const id = readUrl.split('/read/')[1].split('?')[0]
    expect(html).toContain('window.__SHARE__')
    expect(html).toContain(`/api/content?token=${token}&share=${id}`)
    expect(html).toContain('#net-status')
    expect(html).toContain('renderContent(data.content)')
    expect(html).toContain('p.textContent = lines[i]')
    // innerHTML 只允许赋静态字面量（fatal 文案，同 watch 页约定）；正文等动态内容全走 textContent
    for (const m of html.matchAll(/\.innerHTML\s*=\s*(.)/g)) {
      expect(m[1], m[0]).toBe("'")
    }
  })

  it('api/resolve：novel 分享拒绝（媒体解析路由不服务正文类）', async () => {
    const id = readUrl.split('/read/')[1].split('?')[0]
    const res = await fetch(`http://127.0.0.1:${novelServer.port}/api/resolve?token=${token}&share=${id}&ep=0`)
    expect(res.status).toBe(400)
  })

  it('api/content：回传 {content} → 200 正文；\\n 保留', async () => {
    const id = readUrl.split('/read/')[1].split('?')[0]
    const res = await fetch(`http://127.0.0.1:${novelServer.port}/api/content?token=${token}&share=${id}&ep=0`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ content: '第一段\n第二段' })
  })

  it('api/content：渲染层回 error → 502 透传原因；误回 url → 502 类型不符', async () => {
    const id = readUrl.split('/read/')[1].split('?')[0]
    const errRes = await fetch(`http://127.0.0.1:${novelServer.port}/api/content?token=${token}&share=${id}&ep=1`)
    expect(errRes.status).toBe(502)
    expect((await errRes.json()).error).toBe('桌面端解析失败')
    const urlRes = await fetch(`http://127.0.0.1:${novelServer.port}/api/content?token=${token}&share=${id}&ep=4`)
    expect(urlRes.status).toBe(502)
    expect((await urlRes.json()).error).toContain('正文解析失败')
  })

  it('api/content：渲染层不回传 → 超时 502 + 阅读页指向', async () => {
    const id = readUrl.split('/read/')[1].split('?')[0]
    const res = await fetch(`http://127.0.0.1:${novelServer.port}/api/content?token=${token}&share=${id}&ep=2`)
    expect(res.status).toBe(502)
    const { error } = await res.json()
    expect(error).toContain('超时')
    expect(error).toContain('小说阅读页')
  })

  it('api/content：超 512KB 正文按字节截断，UTF-8 尾不破', async () => {
    const id = readUrl.split('/read/')[1].split('?')[0]
    const res = await fetch(`http://127.0.0.1:${novelServer.port}/api/content?token=${token}&share=${id}&ep=3`)
    expect(res.status).toBe(200)
    const { content } = await res.json()
    expect(Buffer.byteLength(content, 'utf8')).toBeLessThanOrEqual(512 * 1024)
    expect(content.endsWith('中')).toBe(true)
    expect(content.includes('\uFFFD')).toBe(false)
  })

  it('api/content：未知分享 / 越界 ep → 404', async () => {
    const id = readUrl.split('/read/')[1].split('?')[0]
    expect((await fetch(`http://127.0.0.1:${novelServer.port}/api/content?token=${token}&share=00000000&ep=0`)).status).toBe(404)
    expect((await fetch(`http://127.0.0.1:${novelServer.port}/api/content?token=${token}&share=${id}&ep=99`)).status).toBe(404)
  })
})

describe('comic 分享（/api/pages 图片路由 + 页面 + kind 边界）', () => {
  const comicServer = createShareServer({
    port: 0,
    resolveLanAddresses: () => ['127.0.0.1'],
    resolveTimeoutMs: 300,
    // 模拟漫画渲染层 resolver：ep0 回图片数组（含内网与非 http 脏值，服务端应滤掉）；
    // ep1 回 error；ep2 误回 url（类型不符）
    requestResolve: (request) => {
      if (request.epIndex === 1) {
        comicServer.onResolveResult(request.reqId, { error: '桌面端解析失败' })
        return
      }
      if (request.epIndex === 2) {
        comicServer.onResolveResult(request.reqId, { url: 'https://cdn.x.com/a.jpg' })
        return
      }
      comicServer.onResolveResult(request.reqId, { pages: ['https://img.x.com/p1.jpg', 'https://img.x.com/p2.jpg', 'http://127.0.0.1:29010/evil.jpg', 'notaurl'] })
    },
  })
  const token = comicServer.token
  let comicUrl = ''

  afterAll(() => comicServer.stop())

  it('prepare：chapterId 不透明串放行 → /comic/ 链接', async () => {
    await comicServer.start()
    const r = comicServer.prepare({
      kind: 'comic',
      title: '测试漫画',
      sourceName: 'copymanga',
      currentIndex: 0,
      items: [
        { name: '第1话', url: 'chapter-uuid-1' },
        { name: '第2话', url: 'chapter-uuid-2' },
        { name: '第3话', url: 'chapter-uuid-3' },
      ],
    })
    expect(r.ok).toBe(true)
    expect(r.url).toBe(`http://127.0.0.1:${comicServer.port}/comic/${r.id}?token=${token}`)
    comicUrl = r.url
  })

  it('comic 页：200 HTML，含 pagesUrl 与图片流脚本（lazy 加载、动态图片走 createElement）', async () => {
    const res = await fetch(comicUrl)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    const html = await res.text()
    const id = comicUrl.split('/comic/')[1].split('?')[0]
    expect(html).toContain('window.__SHARE__')
    expect(html).toContain(`/api/pages?token=${token}&share=${id}`)
    expect(html).toContain("img.loading = 'lazy'")
    expect(html).toContain('pagesBox.appendChild(img)')
    // innerHTML 只允许赋静态字面量（fatal 文案，同 watch 页约定）
    for (const m of html.matchAll(/\.innerHTML\s*=\s*(.)/g)) {
      expect(m[1], m[0]).toBe("'")
    }
  })

  it('api/resolve：comic 分享拒绝（媒体解析路由不服务图片类）', async () => {
    const id = comicUrl.split('/comic/')[1].split('?')[0]
    const res = await fetch(`http://127.0.0.1:${comicServer.port}/api/resolve?token=${token}&share=${id}&ep=0`)
    expect(res.status).toBe(400)
  })

  it('api/pages：回传 {pages} → 200 相对代理数组；内网/非 http 图片被滤掉', async () => {
    const id = comicUrl.split('/comic/')[1].split('?')[0]
    const res = await fetch(`http://127.0.0.1:${comicServer.port}/api/pages?token=${token}&share=${id}&ep=0`)
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.pages).toEqual([
      `/stream?token=${token}&u=${encodeURIComponent('https://img.x.com/p1.jpg')}`,
      `/stream?token=${token}&u=${encodeURIComponent('https://img.x.com/p2.jpg')}`,
    ])
  })

  it('api/pages：渲染层回 error → 502 透传原因；误回 url → 502 类型不符', async () => {
    const id = comicUrl.split('/comic/')[1].split('?')[0]
    const e1 = await fetch(`http://127.0.0.1:${comicServer.port}/api/pages?token=${token}&share=${id}&ep=1`)
    expect(e1.status).toBe(502)
    expect((await e1.json()).error).toContain('桌面端解析失败')
    const e2 = await fetch(`http://127.0.0.1:${comicServer.port}/api/pages?token=${token}&share=${id}&ep=2`)
    expect(e2.status).toBe(502)
  })

  it('api/pages：video 分享拒绝（图片路由不服务媒体类）+ 未知分享 404', async () => {
    const v = comicServer.prepare({ kind: 'video', title: 'v', items: [{ name: '第1集', url: 'https://cdn.x.com/v.m3u8' }] })
    const vid = v.url.split('/watch/')[1].split('?')[0]
    expect((await fetch(`http://127.0.0.1:${comicServer.port}/api/pages?token=${token}&share=${vid}&ep=0`)).status).toBe(400)
    expect((await fetch(`http://127.0.0.1:${comicServer.port}/api/pages?token=${token}&share=00000000&ep=0`)).status).toBe(404)
  })
})

describe('遥控命令桥（/api/remote + /remote 页）', () => {
  const remoteServer = createShareServer({
    port: 0,
    resolveLanAddresses: () => ['127.0.0.1'],
    resolveTimeoutMs: 300,
    requestCmd: (request) => {
      const cmd = request.cmd
      if (cmd.type === 'state') {
        remoteServer.onResolveResult(request.reqId, {
          state: { playing: true, currentTime: 12.5, duration: 100, volume: 0.8, episodeIndex: 1, episodeCount: 2, episodeName: '第2集' },
        })
      }
      else if (cmd.type === 'dlna-search') {
        remoteServer.onResolveResult(request.reqId, { state: { playing: false, devices: [{ name: '客厅电视', controlURL: 'http://tv/desc.xml' }] } })
      }
      else if (cmd.type === 'dlna-cast') {
        return // 不回传：挂起上限/超时用例用（白名单内的无回执类型）
      }
      else {
        remoteServer.onResolveResult(request.reqId, { state: { playing: false, currentTime: 0, duration: 100 } })
      }
    },
  })
  const token = remoteServer.token
  let shareId = ''

  afterAll(() => remoteServer.stop())

  it('prepare + /remote 页（仅 video；其他 kind 落过期页）', async () => {
    await remoteServer.start()
    const v = remoteServer.prepare({ kind: 'video', title: '遥控测试', currentIndex: 1, items: [{ name: '第1集', url: 'https://cdn.x.com/1.m3u8' }, { name: '第2集', url: 'https://cdn.x.com/2.m3u8' }] })
    shareId = v.id
    const page = await fetch(`http://127.0.0.1:${remoteServer.port}/remote/${shareId}?token=${token}`)
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain(`/api/remote?token=${token}&share=${shareId}`)
    expect(html).toContain('cast-btn')
    const m = remoteServer.prepare({ kind: 'music', title: 'm', items: [{ name: '歌' }] })
    expect((await fetch(`http://127.0.0.1:${remoteServer.port}/remote/${m.id}?token=${token}`)).status).toBe(404)
  })

  it('state 命令：回执渲染层 state 快照透传', async () => {
    const cmd = encodeURIComponent(JSON.stringify({ type: 'state' }))
    const res = await fetch(`http://127.0.0.1:${remoteServer.port}/api/remote?token=${token}&share=${shareId}&cmd=${cmd}`)
    expect(res.status).toBe(200)
    const st = (await res.json()).state
    expect(st.playing).toBe(true)
    expect(st.episodeIndex).toBe(1)
    expect(st.episodeName).toBe('第2集')
  })

  it('dlna-search：devices 透传', async () => {
    const cmd = encodeURIComponent(JSON.stringify({ type: 'dlna-search' }))
    const st = (await (await fetch(`http://127.0.0.1:${remoteServer.port}/api/remote?token=${token}&share=${shareId}&cmd=${cmd}`)).json()).state
    expect(st.devices).toEqual([{ name: '客厅电视', controlURL: 'http://tv/desc.xml' }])
  })

  it('命令挂起上限 + 超时语义 + 未知分享 404 + 非 video 400', async () => {
    const hang = encodeURIComponent(JSON.stringify({ type: 'dlna-cast' }))
    const t1 = fetch(`http://127.0.0.1:${remoteServer.port}/api/remote?token=${token}&share=${shareId}&cmd=${hang}`)
    const t2 = fetch(`http://127.0.0.1:${remoteServer.port}/api/remote?token=${token}&share=${shareId}&cmd=${hang}`)
    const r1 = await t1
    // 第一个挂起占用中，第二个立即被并发上限拒（MAX_PENDING_RESOLVES）
    expect((await t2).status).toBe(502)
    expect((await r1.json()).error).toContain('超时')
    const bad = await fetch(`http://127.0.0.1:${remoteServer.port}/api/remote?token=${token}&share=00000000&cmd=%7B%22type%22%3A%22state%22%7D`)
    expect(bad.status).toBe(404)
  })

  it('cmd.type 白名单：未知类型 400（不转发渲染层）', async () => {
    const evil = encodeURIComponent(JSON.stringify({ type: 'eval-js' }))
    const res = await fetch(`http://127.0.0.1:${remoteServer.port}/api/remote?token=${token}&share=${shareId}&cmd=${evil}`)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('命令无效')
  })

  it('progress 载荷校验：负数/非整数/t>dur 全 400；合法 progress 200 即回（fire-and-forget）', async () => {
    const send = (obj) => fetch(`http://127.0.0.1:${remoteServer.port}/api/remote?token=${token}&share=${shareId}&cmd=${encodeURIComponent(JSON.stringify(obj))}`)
    expect((await send({ type: 'progress', ep: -1, t: 5 })).status).toBe(400)
    expect((await send({ type: 'progress', ep: 0, t: 1.5 })).status).toBe(400)
    expect((await send({ type: 'progress', ep: 0, t: 700, dur: 600 })).status).toBe(400)
    const ok = await send({ type: 'progress', ep: 1, t: 45, dur: 600 })
    expect(ok.status).toBe(200)
    expect(((await ok.json()).state)).toBeNull()
  })
})

describe('分享生命周期管理（list/revoke/root/manifest/icon/离线横幅）', () => {
  const mgr = createShareServer({
    port: 0,
    resolveLanAddresses: () => ['127.0.0.1'],
    requestResolve: (request) => {
      mgr.onResolveResult(request.reqId, { url: 'https://cdn.x.com/a.m3u8' })
    },
  })
  const token = mgr.token

  afterAll(() => mgr.stop())

  it('listShares：登记后列出（kind/title/createdAt/url 带 token）', async () => {
    await mgr.start()
    const r = mgr.prepare({ kind: 'video', title: '管理测试', currentIndex: 0, items: [{ name: '第1集', url: 'https://cdn.x.com/1.m3u8' }] })
    const list = mgr.listShares()
    expect(list).toHaveLength(1)
    expect(list[0].id).toBe(r.id)
    expect(list[0].kind).toBe('video')
    expect(list[0].title).toBe('管理测试')
    expect(list[0].createdAt).toBeGreaterThan(0)
    expect(list[0].url).toContain(`/watch/${r.id}?token=${token}`)
  })

  it('api/shares：GET 列表（token 门控）+ revoke 失效后列表与扫码同步消失', async () => {
    const r = mgr.prepare({ kind: 'music', title: '待失效', items: [{ name: '歌' }] })
    const listed = await (await fetch(`http://127.0.0.1:${mgr.port}/api/shares?token=${token}`)).json()
    expect(listed.shares.map(s => s.id)).toContain(r.id)
    expect((await fetch(`http://127.0.0.1:${mgr.port}/api/shares`)).status).toBe(403)
    const revoked = await (await fetch(`http://127.0.0.1:${mgr.port}/api/shares/revoke?token=${token}&id=${r.id}`)).json()
    expect(revoked.ok).toBe(true)
    expect(mgr.listShares().some(s => s.id === r.id)).toBe(false)
    // 失效后扫码 → 404 过期页
    expect((await fetch(r.url)).status).toBe(404)
  })

  it('root：无分享落引导页；有分享 302 到最新一条', async () => {
    const none = await fetch(`http://127.0.0.1:${mgr.port}/?token=${token}`, { redirect: 'manual' })
    if (mgr.listShares().length === 0) {
      expect(none.status).toBe(200)
      expect(await none.text()).toContain('还没有活跃的分享')
    }
    const r = mgr.prepare({ kind: 'novel', title: '跳转目标', items: [{ name: '第一章', url: 'ch-1' }] })
    const redir = await fetch(`http://127.0.0.1:${mgr.port}/?token=${token}`, { redirect: 'manual' })
    expect(redir.status).toBe(302)
    expect(redir.headers.get('location')).toBe(r.url)
  })

  it('manifest + icon：token 门控、manifest 字段齐全、icon 为 svg', async () => {
    expect((await fetch(`http://127.0.0.1:${mgr.port}/manifest.webmanifest`)).status).toBe(403)
    const m = await (await fetch(`http://127.0.0.1:${mgr.port}/manifest.webmanifest?token=${token}`)).json()
    expect(m.start_url).toBe(`/?token=${token}`)
    expect(m.display).toBe('standalone')
    expect(m.icons[0].src).toContain('/icon.svg')
    const icon = await fetch(`http://127.0.0.1:${mgr.port}/icon.svg?token=${token}`)
    expect(icon.status).toBe(200)
    expect(await icon.text()).toContain('<svg')
  })

  it('页面带离线横幅 + 健康检测脚本 + manifest 链接', async () => {
    const r = mgr.prepare({ kind: 'video', title: '横幅检查', currentIndex: 0, items: [{ name: '第1集', url: 'https://cdn.x.com/1.m3u8' }] })
    const html = await (await fetch(r.url)).text()
    expect(html).toContain('id="offline-banner"')
    expect(html).toContain('checkHealth')
    expect(html).toContain('rel="manifest"')
    expect(html).toContain('电脑可能已休眠')
  })

  it('prepare 内容去重：同内容复用 shareId（不搅动 LRU），失效后重建为新 id', async () => {
    const dedupe = createShareServer({ port: 0, resolveLanAddresses: () => ['127.0.0.1'] })
    await dedupe.start()
    const a1 = dedupe.prepare({ kind: 'video', title: '剧A', currentIndex: 0, items: [{ name: '第1集', url: 'https://cdn.x.com/a1.m3u8' }] })
    const b = dedupe.prepare({ kind: 'video', title: '剧B', currentIndex: 0, items: [{ name: '第1集', url: 'https://cdn.x.com/b1.m3u8' }] })
    const a2 = dedupe.prepare({ kind: 'video', title: '剧A', currentIndex: 2, items: [{ name: '第1集', url: 'https://cdn.x.com/a1.m3u8' }] })
    // 同内容（currentIndex 不同也算同内容）→ 复用 id、初始集校准、不新增条目
    expect(a2.id).toBe(a1.id)
    expect(dedupe.listShares()).toHaveLength(2)
    expect(dedupe.listShares().find(s => s.id === a1.id).url).toBe(a2.url)
    // 失效后再 prepare 同内容 → 重建为新 id
    dedupe.revokeShare(a1.id)
    const a3 = dedupe.prepare({ kind: 'video', title: '剧A', currentIndex: 0, items: [{ name: '第1集', url: 'https://cdn.x.com/a1.m3u8' }] })
    expect(a3.id).not.toBe(a1.id)
    expect(b.url).not.toBe(a3.url)
    dedupe.stop()
  })

  it('prepare 去重不搅动 LRU：重复生成同一内容不会淘汰其他分享', async () => {
    const churn = createShareServer({ port: 0, resolveLanAddresses: () => ['127.0.0.1'] })
    await churn.start()
    const first = churn.prepare({ kind: 'video', title: '最早的', items: [{ name: '第1集', url: 'https://cdn.x.com/f.m3u8' }] })
    for (let i = 0; i < 3; i++) {
      churn.prepare({ kind: 'video', title: ' filler' + i, items: [{ name: '第1集', url: 'https://cdn.x.com/f' + i + '.m3u8' }] })
    }
    // 反复重新生成同一部剧（刷新二维码场景）
    for (let i = 0; i < 5; i++) {
      churn.prepare({ kind: 'video', title: '反复生成', items: [{ name: '第1集', url: 'https://cdn.x.com/r.m3u8' }] })
    }
    const titles = churn.listShares().map(s => s.title)
    expect(titles).toContain('最早的') // 未被反复生成的内容挤掉
    expect(churn.listShares().find(s => s.id === first.id)).toBeDefined()
    churn.stop()
  })
})

describe('createShareServer options.host', () => {
  it('默认 0.0.0.0（桌面端行为不变），传 host 时用指定地址（CLI 本机播放 127.0.0.1）', async () => {
    const original = http.Server.prototype.listen
    const calledWith = []
    http.Server.prototype.listen = function (...args) {
      calledWith.push(args[1])
      return original.apply(this, args)
    }
    try {
      const local = createShareServer({ port: 0, host: '127.0.0.1', resolveLanAddresses: () => ['127.0.0.1'] })
      await local.start()
      expect(calledWith).toContain('127.0.0.1')
      local.stop()

      calledWith.length = 0
      const lan = createShareServer({ port: 0, resolveLanAddresses: () => ['127.0.0.1'] })
      await lan.start()
      expect(calledWith).toContain('0.0.0.0')
      lan.stop()
    }
    finally {
      http.Server.prototype.listen = original
    }
  })
})
