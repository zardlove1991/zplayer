import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installNodePlatformHttp } from '../src/platform/node-fetch-client'
import { subscriptionCachePath } from '../src/config/store'
import { createSubscriptionProvider } from '../src/providers/subscription'

installNodePlatformHttp()

let server: Server
let base = ''
const fixture = (p: string) => readFileSync(join(__dirname, 'fixtures', p), 'utf8')

// m3u 路由的状态开关（测缓存 stale：灌缓存后把路由掐成 404）
let m3uStatus = 200

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    if (u.pathname === '/tvbox.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(fixture('tvbox-config.json'))
    }
    else if (u.pathname === '/ch.m3u') {
      res.writeHead(m3uStatus)
      res.end(m3uStatus === 200 ? fixture('channels.m3u') : '')
    }
    else if (u.pathname === '/ch.txt') { res.writeHead(200); res.end(fixture('channels.txt')) }
    else if (u.pathname === '/multi.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ urls: [{ url: 'https://a.example/config.json', name: 'A' }] }))
    }
    else if (u.pathname === '/garbage') { res.writeHead(200); res.end('<html>gateway error page</html>') }
    else { res.writeHead(404); res.end() }
  })
  await new Promise<void>(r => server.listen(0, () => r()))
  base = `http://127.0.0.1:${(server.address() as any).port}`
})
afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()))
})

let cacheDirPath = ''
beforeEach(() => {
  cacheDirPath = mkdtempSync(join(tmpdir(), 'zp-cli-cache-'))
  process.env.ZPLAYER_CLI_CACHE_DIR = cacheDirPath
})
afterEach(() => {
  delete process.env.ZPLAYER_CLI_CACHE_DIR
  rmSync(cacheDirPath, { recursive: true, force: true })
  m3uStatus = 200
})

const loadOpts = { refresh: true, timeoutMs: 5000 }

describe('subscription provider', () => {
  it('tvbox 配置：t1 映射、drpy/csp/type4 进 skipped notes、lives 导出（{name} 模板 epg 丢弃）', async () => {
    const provider = createSubscriptionProvider(
      [{ id: 's1', name: 'S1', url: `${base}/tvbox.json`, kind: 'auto' }],
      { refresh: true, timeoutMs: 5000 },
    )
    const { pack, notes } = await provider.load(loadOpts)
    const video = pack.domains.video ?? []
    // t1 映射 + drpy 以 t4-drpys 占位条目进 pack（引擎给 skipped local-gateway-required）
    expect(video).toHaveLength(2)
    expect(video[0]).toMatchObject({ id: 'tvbox_s1_ff1', type: 't1', url: 'https://api.ff.example/api.php/provide/vod' })
    expect(video.find(v => v.type === 't4-drpys')).toMatchObject({ id: 'tvbox_s1_dr1', name: 'drpy源' })
    const live = pack.domains.live ?? []
    expect(live).toHaveLength(1)
    expect(live[0].epgUrl).toBeUndefined()
    expect(notes.join(' ')).toMatch(/跳过 3/)
  })

  it('m3u 订阅（auto 判定）：解析频道 > 0 → live 条目', async () => {
    const provider = createSubscriptionProvider(
      [{ id: 's2', name: 'S2', url: `${base}/ch.m3u`, kind: 'auto' }],
      { refresh: true, timeoutMs: 5000 },
    )
    const { pack, notes } = await provider.load(loadOpts)
    expect(pack.domains.live).toHaveLength(1)
    expect(pack.domains.live![0].url).toBe(`${base}/ch.m3u`)
    expect(notes.join(' ')).not.toMatch(/解析失败/)
  })

  it('两个都解析失败（tvbox JSON 不成立 + 0 频道）→ 解析失败 note 带脱敏原文；好订阅不受连坐', async () => {
    const provider = createSubscriptionProvider(
      [
        { id: 's3', name: '坏', url: `${base}/garbage`, kind: 'auto' },
        { id: 's4', name: '好', url: `${base}/ch.txt`, kind: 'auto' },
      ],
      { refresh: true, timeoutMs: 5000 },
    )
    const { pack, notes } = await provider.load(loadOpts)
    expect(pack.domains.live).toHaveLength(1) // 只有 s4
    expect(pack.domains.live![0].id).toBe('sub_s4')
    const noteText = notes.join(' ')
    expect(noteText).toMatch(/s3/)
    expect(noteText).toMatch(/解析失败/)
    expect(noteText).toContain('gateway error page') // 原文前 200 字符
  })

  it('缓存：refresh=false 走缓存；上游 404 且缓存过期 → stale 兜底；404 无缓存 → 失败 note', async () => {
    const url = `${base}/ch.m3u`
    const provider = createSubscriptionProvider(
      [{ id: 's5', name: 'S5', url, kind: 'auto' }],
      { refresh: false, timeoutMs: 5000 },
    )
    await provider.load(loadOpts) // refresh=true 灌缓存
    // 把缓存 fetchedAt 改旧（31min 前），使其落入过期区间
    const cacheFile = subscriptionCachePath(url)
    const cache = JSON.parse(readFileSync(cacheFile, 'utf8'))
    cache.fetchedAt = Date.now() - 31 * 60 * 1000
    writeFileSync(cacheFile, JSON.stringify(cache))
    m3uStatus = 404 // 掐上游
    const { pack, notes } = await provider.load({ refresh: false, timeoutMs: 5000 })
    expect(pack.domains.live).toHaveLength(1) // stale 缓存兜住
    expect(notes.join(' ')).toMatch(/stale/)

    const providerNoCache = createSubscriptionProvider(
      [{ id: 's6', name: 'S6', url: `${base}/never-cached.m3u`, kind: 'auto' }],
      { refresh: false, timeoutMs: 5000 },
    )
    const { pack: p6, notes: n6 } = await providerNoCache.load({ refresh: false, timeoutMs: 5000 })
    expect(p6.domains.live ?? []).toHaveLength(0)
    expect(n6.join(' ')).toMatch(/S6/)
  })

  it('纯多仓（顶层 urls 无 sites/lives）→ 准确报「多仓 v1 不跟进」，不落清单判定的「解析失败」', async () => {
    const provider = createSubscriptionProvider(
      [{ id: 's7', name: 'S7', url: `${base}/multi.json`, kind: 'auto' }],
      { refresh: true, timeoutMs: 5000 },
    )
    const { pack, notes } = await provider.load(loadOpts)
    expect(pack.domains.live ?? []).toHaveLength(0)
    expect(pack.domains.video ?? []).toHaveLength(0)
    expect(notes.join(' ')).toMatch(/多仓配置（顶层 urls），v1 不跟进/)
    expect(notes.join(' ')).not.toMatch(/解析失败/)
  })
})
