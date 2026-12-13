import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import { createServer, type Server } from 'node:http'
import { lookup as systemLookup } from 'node:dns'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseCliArgs } from '../src/mcp/args'
import { callTool, finishWithLocalLink, MAX_PARALLEL_CALLS, MAX_TIMEOUT_SECONDS, TOOL_NAMES } from '../src/mcp/tools'
import { classifyAddress, installHostGate, type IpVerdict } from '../src/platform/host-gate'
import { installNodePlatformHttp, setMaxBodyBytes } from '../src/platform/node-fetch-client'

// 漫画工具分支用桩隔离真实网络：内置站走公网，这里只验证出参形状与零 URL 泄漏。
vi.mock('../src/core/comic-find', () => ({
  searchComics: vi.fn(async () => ({
    comics: [{ title: '三体', author: '刘慈欣', site: 'copymanga', bookId: 'santi', sourceCount: 1, lastChapter: '第1话' }],
    total: 1,
    coverage: { sources: 1, answered: 1, failed: 0, skipped: 0 },
    timedOut: false,
  })),
}))

// 工具层测试：门禁用测试替身（把 127.0.0.1 当公网）让回环假服务充当「公网上游」，
// 其余地址照真实口径拒绝。全程断言 process.stdout.write 没被调用（stdout 是协议信道）。
installNodePlatformHttp()

const double = (ip: string): IpVerdict => (ip === '127.0.0.1' ? 'public' : 'reserved')
installHostGate({ classify: double })

let server: Server
let base = ''
let cacheDir: string
const hits = new Map<string, number>()
const hangClosed: Array<Promise<void>> = []
let writeSpy: MockInstance<typeof process.stdout.write>

const T1_VIDEO = { vod_id: 9, vod_name: '测试剧', vod_remarks: '全12集' }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const hit = (p: string) => hits.get(p) ?? 0

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    hits.set(u.pathname, hit(u.pathname) + 1)
    const json = (body: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (u.pathname === '/hang') {
      // 挂死端点：不回包；记录连接关闭时刻（验证到点 / 取消确实中止了在途请求）
      hangClosed.push(new Promise<void>((r) => { req.socket.once('close', () => r()) }))
      return
    }
    if (u.pathname === '/dead') {
      res.writeHead(500)
      res.end('boom')
      return
    }
    if (u.pathname === '/dead404') {
      res.writeHead(404)
      res.end()
      return
    }
    if (u.pathname === '/vod' && u.searchParams.get('ac') === 'class') json({ class: [{ type_id: 1, type_name: '剧情' }] })
    else if (u.pathname === '/vod' && u.searchParams.get('ac') === 'detail') json({ list: [{ ...T1_VIDEO, vod_play_from: 'L1', vod_play_url: `第1集$${base}/1.m3u8` }] })
    else if (u.pathname === '/vod' && (u.searchParams.get('wd') !== null || u.searchParams.get('ac') === 'videolist')) json({ page: 1, pagecount: 1, total: 1, list: [T1_VIDEO] })
    else if (u.pathname === '/tvbox.json' || u.pathname === '/tvbox-hang.json' || u.pathname === '/tvbox-many.json' || u.pathname === '/tvbox-fake.json') {
      // 只有基础订阅带直播源（分页用例要精确控制 total）
      const plain = u.pathname === '/tvbox.json'
      const many = u.pathname === '/tvbox-many.json'
      const hang = u.pathname === '/tvbox-hang.json'
      const fake = u.pathname === '/tvbox-fake.json'
      json({
        sites: fake
          ? [1, 2].map(i => ({ key: `f${i}`, name: `假域${i}`, type: 1, api: `http://f${i}.test/vod` }))
          : [
              { key: 'good', name: '好源', type: 1, api: `${base}/vod` },
              { key: 'dr1', name: 'drpy源', type: 3, api: 'https://raw.example/drpy2.min.js', ext: 'https://raw.example/x.js' },
              ...(many ? [1, 2, 3, 4].map(i => ({ key: `d${i}`, name: `坏源${i}`, type: 1, api: `${base}/dead?i=${i}` })) : []),
              ...(hang ? [{ key: 'h', name: '挂起源', type: 1, api: `${base}/hang` }] : []),
            ],
        ...(plain ? { lives: [{ name: '直播', type: 0, url: `${base}/list.m3u` }] } : {}),
      })
    }
    else if (u.pathname === '/list.m3u') {
      // 3 好 1 坏（坏的在第 2 位）：抽样 3 个 = 第 1、3 位 → 全好；抽 5 个 = 全部 → 3/4
      res.writeHead(200)
      res.end(`#EXTM3U\n#EXTINF:-1 g,CCTV-1\n${base}/1.m3u8\n#EXTINF:-1 g,Dead-TV\n${base}/deadstream\n#EXTINF:-1 g,CCTV-2\n${base}/1.m3u8\n#EXTINF:-1 g,CCTV-3\n${base}/1.m3u8\n`)
    }
    else if (u.pathname === '/1.m3u8') {
      res.writeHead(206, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('#EXTM3U\n#EXTINF:4,\ns.ts\n')
    }
    else if (u.pathname === '/deadstream') {
      res.writeHead(404)
      res.end()
    }
    else if (u.pathname === '/missing.m3u') {
      res.writeHead(404)
      res.end()
    }
    else if (u.pathname === '/huge.m3u') {
      // 超过响应体上限的清单（上限由用例临时调小）
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(256 * 1024) })
      res.end(Buffer.alloc(256 * 1024, 0x23))
    }
    else {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(server.address() as any).port}`
  cacheDir = mkdtempSync(join(tmpdir(), 'zp-mcp-tools-'))
  process.env.ZPLAYER_CLI_CACHE_DIR = cacheDir
  // track_title 写 configDir，测试必须重定向，绝不碰真实用户目录
  process.env.ZPLAYER_CLI_CONFIG_DIR = cacheDir
})

afterAll(async () => {
  delete process.env.ZPLAYER_CLI_CACHE_DIR
  delete process.env.ZPLAYER_CLI_CONFIG_DIR
  rmSync(cacheDir, { recursive: true, force: true })
  server.closeAllConnections?.()
  await new Promise<void>(r => server.close(() => r()))
  installHostGate({ classify: double }) // 还原（fake-ip 用例会换 lookup）
})

beforeEach(() => {
  writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
})

afterEach(() => {
  expect(writeSpy).not.toHaveBeenCalled()
  writeSpy.mockRestore()
})

describe('注册表', () => {
  it('三个只读工具', () => {
    expect(TOOL_NAMES).toEqual(['probe_video_source', 'probe_live_source', 'check_subscription', 'search_video', 'check_my_sources', 'play_locally', 'find_channel', 'channel_guide', 'catchup', 'track_title', 'check_updates', 'continue_watching', 'open_in_app', 'create_share_link', 'search_music', 'search_reading'])
    expect(MAX_TIMEOUT_SECONDS).toBe(25)
  })
})

describe('callTool：调用本身失败的情形', () => {
  it('未知工具 / 入参不合法 → isError，不发请求', async () => {
    const unknown = await callTool('nope', {})
    expect(unknown.isError).toBe(true)
    expect(unknown.text).toContain('未知工具')
    const bad = await callTool('probe_video_source', { url: 123 })
    expect(bad.isError).toBe(true)
    expect(bad.text).toContain('入参不合法')
    expect((await callTool('probe_video_source', {})).isError).toBe(true)
    expect((await callTool('probe_live_source', { url: `${base}/list.m3u`, channelSample: 999 })).isError).toBe(true)
    expect(hit('/vod')).toBe(0)
  })

  it('地址被拒：回环（替身口径外的）/ localhost / 非 http(s) → blocked，服务端零命中', async () => {
    const lit = await callTool('probe_video_source', { url: 'http://127.0.0.2:8080/vod' })
    expect(lit.isError).toBe(true)
    expect(lit.data).toMatchObject({ blocked: true, kind: 'address' })
    expect(lit.text).toContain('zplayer probe')

    const priv = await callTool('probe_video_source', { url: 'http://10.0.0.1/vod' })
    expect(priv.data).toMatchObject({ blocked: true, kind: 'address' })

    const local = await callTool('probe_live_source', { url: 'http://localhost:1234/a.m3u' })
    expect(local.data).toMatchObject({ blocked: true, kind: 'name' })

    for (const url of ['file:///etc/passwd', 'ftp://example.com/x', 'not a url']) {
      const r = await callTool('check_subscription', { url })
      expect(r.data, url).toMatchObject({ blocked: true, kind: 'scheme' })
    }
    expect(hit('/vod')).toBe(0)
  })
})

describe('probe_video_source', () => {
  it('正常路径：t1 源 ok，字段对齐 VideoObservation', async () => {
    const r = await callTool('probe_video_source', { url: `${base}/vod`, type: 't1', name: '测试' })
    expect(r.isError, JSON.stringify(r)).toBeUndefined()
    expect(r.data).toMatchObject({ status: 'ok', reason: null, timedOut: false })
    expect(r.data.checks).toMatchObject({ categories: { ok: true, count: 1 }, search: { selfHit: true }, detail: { ok: true } })
    expect((r.data.checks as any).play).toBeUndefined()
    expect(r.text).toContain('可用')
  })

  it('deep=true 验证播放地址', async () => {
    const r = await callTool('probe_video_source', { url: `${base}/vod`, deep: true })
    expect(r.data.status).toBe('ok')
    expect((r.data.checks as any).play.ok).toBe(true)
  })

  it('死源（500）→ fail，error 带具体原因', async () => {
    const r = await callTool('probe_video_source', { url: `${base}/dead` })
    expect(r.isError, JSON.stringify(r)).toBeFalsy()
    expect(r.data.status).toBe('fail')
    expect(String(r.data.error)).toBe('HTTP 500')
  })

  it('超时预算：到点中止在途请求，回 timedOut（不是 isError）', async () => {
    const closedBefore = hangClosed.length
    const started = Date.now()
    const r = await callTool('probe_video_source', { url: `${base}/hang`, timeoutSeconds: 1 })
    expect(Date.now() - started).toBeLessThan(4000)
    expect(r.isError).toBeUndefined()
    expect(r.data).toMatchObject({ timedOut: true, status: 'fail' })
    expect(r.text).toContain('没有探完')
    expect(hangClosed.length).toBeGreaterThan(closedBefore)
    await Promise.race([hangClosed[hangClosed.length - 1]!, sleep(3000)])
  })

  it('出参脱敏：URL 凭据不进结果', async () => {
    const r = await callTool('probe_live_source', { url: `${base}/missing.m3u?token=SECRETOKEN&sign=SIGNVALUE&keep=1` })
    expect(JSON.stringify(r)).not.toContain('SECRETOKEN')
    expect(JSON.stringify(r)).not.toContain('SIGNVALUE')
    expect(String(r.data.error)).toBe('HTTP 404')
  })
})

describe('probe_live_source', () => {
  it('正常路径：清单解析 + 抽样探活，失败频道带名称与错误', async () => {
    const r = await callTool('probe_live_source', { url: `${base}/list.m3u` })
    expect(r.isError, JSON.stringify(r)).toBeUndefined()
    expect(r.data.status).toBe('ok')
    expect(r.data.channelStats).toMatchObject({ total: 4, ok: 3, fail: 1 })
    expect(r.data.failedChannels).toHaveLength(1)
    expect((r.data.failedChannels as any[])[0]).toMatchObject({ name: 'Dead-TV' })
    expect(r.text).toContain('直播源')
  })

  it('checkChannels=false 只解析清单', async () => {
    const r = await callTool('probe_live_source', { url: `${base}/list.m3u`, checkChannels: false })
    expect(r.data).toMatchObject({ status: 'ok', channelStats: { total: 4 }, failedChannels: [] })
  })

  it('清单 404 → fail parse-error，error 带原因', async () => {
    const r = await callTool('probe_live_source', { url: `${base}/missing.m3u` })
    expect(r.data.status).toBe('fail')
    expect(r.data.reason).toBe('parse-error')
    expect(String(r.data.error)).toContain('404')
  })

  it('清单超过响应体上限：fail 而不是把内存吃光，error 指明改用 CLI，不重试', async () => {
    const before = hit('/huge.m3u')
    setMaxBodyBytes(64 * 1024)
    try {
      const r = await callTool('probe_live_source', { url: `${base}/huge.m3u` })
      expect(r.isError, JSON.stringify(r)).toBeUndefined()
      expect(r.data).toMatchObject({ status: 'fail', reason: 'parse-error', timedOut: false })
      expect(String(r.data.error)).toContain('[body-too-large]')
      expect(String(r.data.error)).toContain('请改用 CLI')
      expect(r.text).toContain('body-too-large')
    }
    finally {
      setMaxBodyBytes(Number.POSITIVE_INFINITY)
    }
    expect(hit('/huge.m3u') - before).toBe(1)
  })
})

describe('check_subscription', () => {
  it('tvbox 订阅：逐源探测，只列非 ok，全探完 nextOffset=null', async () => {
    const r = await callTool('check_subscription', { url: `${base}/tvbox.json` })
    expect(r.isError).toBeUndefined()
    expect(r.data).toMatchObject({ total: 3, probed: 3, nextOffset: null, timedOut: false, truncated: false })
    expect(r.data.summary).toEqual({
      video: { ok: 1, degraded: 0, fail: 0, skipped: 1 }, // drpy 源 = skipped local-gateway-required
      live: { ok: 1, degraded: 0, fail: 0, skipped: 0 },
    })
    expect(r.data.issues).toHaveLength(1)
    expect((r.data.issues as any[])[0]).toMatchObject({ domain: 'video', status: 'skipped', reason: 'local-gateway-required' })
    expect(r.text).toContain('已全部探完')
  })

  it('domain 过滤', async () => {
    const r = await callTool('check_subscription', { url: `${base}/tvbox.json`, domain: 'video' })
    expect(r.data.total).toBe(2)
  })

  it('分页：nextOffset 指向下一页，直到 null', async () => {
    const p1 = await callTool('check_subscription', { url: `${base}/tvbox-many.json`, offset: 0, limit: 2 })
    expect(p1.data).toMatchObject({ total: 6, offset: 0, probed: 2, nextOffset: 2 })
    const p2 = await callTool('check_subscription', { url: `${base}/tvbox-many.json`, offset: 2, limit: 2 })
    expect(p2.data).toMatchObject({ offset: 2, probed: 2, nextOffset: 4 })
    const p3 = await callTool('check_subscription', { url: `${base}/tvbox-many.json`, offset: 4, limit: 2 })
    expect(p3.data).toMatchObject({ offset: 4, probed: 2, nextOffset: null })
    expect(p3.data.issues).toHaveLength(2)
    // offset 越界钳到末位，不报错
    const p4 = await callTool('check_subscription', { url: `${base}/tvbox-many.json`, offset: 9999, limit: 2 })
    expect(p4.data).toMatchObject({ offset: 5, probed: 1 })
  })

  it('预算用完：保住已探完的部分，nextOffset 指向页内第一个没探的', async () => {
    const r = await callTool('check_subscription', { url: `${base}/tvbox-hang.json`, timeoutSeconds: 2 })
    expect(r.isError).toBeUndefined()
    expect(r.data).toMatchObject({ timedOut: true, total: 3 })
    expect(r.data.probed).toBe(2)
    expect(r.data.nextOffset).toBe(2)
    expect(r.text).toContain('offset=2')
  })

  it('解析不出任何源 → isError 并带 provider 说明', async () => {
    const r = await callTool('check_subscription', { url: `${base}/dead404`, kind: 'tvbox' })
    expect(r.isError).toBe(true)
    expect(r.data.total).toBe(0)
    expect(r.text).toContain('没有解析出任何源')
  })
})

describe('并发闸', () => {
  it(`超过 ${MAX_PARALLEL_CALLS} 个并发 → 立即回 busy，不排队`, async () => {
    const before = hangClosed.length
    const p1 = callTool('probe_video_source', { url: `${base}/hang?c=1`, timeoutSeconds: 1 })
    const p2 = callTool('probe_video_source', { url: `${base}/hang?c=2`, timeoutSeconds: 1 })
    const third = await callTool('probe_video_source', { url: `${base}/hang?c=3`, timeoutSeconds: 1 })
    expect(third.isError, JSON.stringify(third)).toBe(true)
    expect(third.data.busy).toBe(true)
    // 挂死端点最终只收到前两个的连接（第三个被闸挡在外面）
    await Promise.all([hangClosed[before]!, hangClosed[before + 1]!, sleep(300)])
    expect(hangClosed.length).toBe(before + 2)
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.data.timedOut, JSON.stringify(r1)).toBe(true)
    expect(r2.data.timedOut).toBe(true)
  })
})

describe('fake-ip 网络', () => {
  it('域名被解析成 fake-ip：单源 error 带加 --dns 的指引；订阅体检给总结提示', async () => {
    const fakeLookup = ((hostname: string, options: any, cb: any) => {
      if (hostname.endsWith('.test')) return setImmediate(() => cb(null, [{ address: '198.18.0.55', family: 4 }]))
      systemLookup(hostname, options, cb)
    }) as any
    // 回环仍按公网（假订阅要能拉到），其余地址用真实口径（198.18/15 → fake-ip）
    installHostGate({ classify: ip => (ip === '127.0.0.1' ? 'public' : classifyAddress(ip)), lookup: fakeLookup })
    try {
      const one = await callTool('probe_video_source', { url: 'http://a.test/vod?token=SECRETOKEN' })
      expect(one.data.status, JSON.stringify(one)).toBe('fail')
      expect(String(one.data.error)).toContain('fake-ip')
      expect(String(one.data.error)).toContain('--dns')
      // 错误文本里的 URL 查询串整体丢弃
      expect(String(one.data.error)).toContain('a.test/vod?…')
      expect(JSON.stringify(one)).not.toContain('SECRETOKEN')

      const sub = await callTool('check_subscription', { url: `${base}/tvbox-fake.json` })
      expect(sub.isError, JSON.stringify(sub)).toBeUndefined()
      expect((sub.data.issues as any[]).length).toBe(2)
      expect(sub.text).toContain('加启动参数 --dns')
    }
    finally {
      installHostGate({ classify: double })
    }
  })
})

describe('parseCliArgs', () => {
  it('--dns 的三种写法 / help / version / 未知参数只收集', () => {
    expect(parseCliArgs([])).toEqual({ help: false, version: false, unknown: [] })
    expect(parseCliArgs(['--dns'])).toMatchObject({ dns: 'https://doh.pub/dns-query' })
    expect(parseCliArgs(['--dns', 'https://1.12.12.12/dns-query'])).toMatchObject({ dns: 'https://1.12.12.12/dns-query' })
    expect(parseCliArgs(['--dns=https://x/dns-query'])).toMatchObject({ dns: 'https://x/dns-query' })
    expect(parseCliArgs(['--dns', '--help'])).toMatchObject({ dns: 'https://doh.pub/dns-query', help: true })
    expect(parseCliArgs(['--version', '--stray', 'x'])).toEqual({ help: false, version: true, unknown: ['--stray', 'x'] })
  })
})

describe('play_locally', () => {
  it('句柄格式非法 → isError，不启动任何进程', async () => {
    const r = await callTool('play_locally', { handle: 'not-a-handle', ep: 0 })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('t1s2')
  })

  it('句柄不存在（未先 search_video）→ isError 并提示先找片', async () => {
    const r = await callTool('play_locally', { handle: 't99s99', ep: 0 })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('search_video')
  })
})

describe('直播工具', () => {
  it('channel_guide / catchup：句柄格式非法 → isError', async () => {
    expect((await callTool('channel_guide', { channel: 'bad' })).isError).toBe(true)
    expect((await callTool('catchup', { channel: 'c0', program: '新闻' })).isError).toBe(true)
  })

  it('channel_guide / catchup：句柄未注册 → isError 并提示先 find_channel', async () => {
    expect((await callTool('channel_guide', { channel: 'c9999' })).text).toContain('find_channel')
    expect((await callTool('catchup', { channel: 'c9999', program: '新闻' })).text).toContain('find_channel')
  })
})

describe('追更与接着看', () => {
  it('track_title：句柄无效 → isError，不写入', async () => {
    const r = await callTool('track_title', { handle: 't99s99' })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('search_video')
  })

  it('继续观看：无进度时返回空清单，不是错误', async () => {
    const r = await callTool('continue_watching', {})
    expect(r.isError).toBeUndefined()
    expect((r.data.entries as unknown[]).length).toBe(0)
  })

  it('check_updates：清单为空时提示用 track_title，不是错误', async () => {
    const r = await callTool('check_updates', {})
    expect(r.isError).toBeUndefined()
    expect(r.text).toContain('track_title')
  })
})

describe('本机播放链接出参', () => {
  it('finishWithLocalLink 保留环回链接的 token，其它字段照常脱敏', () => {
    const url = 'http://127.0.0.1:29055/watch/abc?token=0123456789abcdef0123456789abcdef'
    const out = finishWithLocalLink(
      { url, name: '测试片', token: 'should-be-masked', note: 'https://up.test/x?sign=secret' },
      `打开 ${url}`,
      url,
    )
    expect(out.data.url).toBe(url)
    expect(out.data.token).toBe('***')
    expect(out.data.note).not.toContain('secret')
    expect(out.text).not.toContain('0123456789abcdef')
  })
})

describe('桌面端助手工具', () => {
  it('桌面端未在线时 open_in_app / create_share_link 给出明确指引，不抛错', async () => {
    const opened = await callTool('open_in_app', { domain: 'video', id: 'v1' })
    expect(opened.isError).toBe(true)
    expect(opened.text).toContain('桌面端')
    const shared = await callTool('create_share_link', { domain: 'video', id: 'v1' })
    expect(shared.isError).toBe(true)
    expect(shared.text).toContain('桌面端')
  })

  it('非法 domain 入参被 zod 拒绝', async () => {
    const r = await callTool('open_in_app', { domain: 'unknown', id: 'v1' })
    expect(r.isError).toBe(true)
  })
})

describe('search_music', () => {
  it('非法平台 / 空关键词被 zod 拒绝，不发任何请求', async () => {
    expect((await callTool('search_music', { keyword: '晴天', platforms: ['bogus'] })).isError).toBe(true)
    expect((await callTool('search_music', { keyword: '' })).isError).toBe(true)
  })
})

describe('search_reading', () => {
  it('非法 domain / 空关键词被 zod 拒绝', async () => {
    expect((await callTool('search_reading', { domain: 'video', keyword: '三体' })).isError).toBe(true)
    expect((await callTool('search_reading', { domain: 'novel', keyword: '' })).isError).toBe(true)
  })

  it('comic 分支返回真实出参形状，零阅读地址 / 图片 URL', async () => {
    const r = await callTool('search_reading', { domain: 'comic', keyword: '三体' })
    expect(r.isError).toBeFalsy()
    expect(r.data.supported).toBe(true)
    expect(r.data.comics).toHaveLength(1)
    expect((r.data.comics as Array<{ title: string }>)[0].title).toBe('三体')
    expect(r.text).toContain('找漫画')
    const json = JSON.stringify(r.data)
    expect(json).not.toContain('sourceUrl')
    expect(json).not.toContain('coverUrl')
  })
})
