import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installNodePlatformHttp } from '../src/platform/node-fetch-client'
import { probeVideoSource } from '../src/probe/video'
import { ProbeScheduler } from '../src/probe/scheduler'

installNodePlatformHttp()

let server: Server
let base = ''

const T1_VIDEO = { vod_id: 9, vod_name: '测试剧', vod_pic: 'https://p/9.jpg', vod_remarks: '全12集', vod_time: '2026-01-01' }

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    const json = (body: any) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (u.pathname === '/dead') { res.writeHead(500); res.end('boom') }
    else if (u.searchParams.get('ac') === 'class') {
      json({ code: 1, class: [{ type_id: 1, type_name: '剧情' }] })
    }
    else if (u.searchParams.get('ac') === 'detail') {
      json({ code: 1, list: [{ ...T1_VIDEO, vod_play_from: '线路1', vod_play_url: `第1集$${base}/media/1.m3u8#第2集$${base}/media/2.m3u8` }] })
    }
    else if (u.searchParams.get('wd') !== null) {
      json({ code: 1, page: 1, pagecount: 1, total: 1, list: [T1_VIDEO] })
    }
    else if (u.searchParams.get('ac') === 'videolist') {
      json({ code: 1, page: 1, pagecount: 1, total: 1, list: [T1_VIDEO] })
    }
    else if (u.pathname === '/media/1.m3u8') {
      res.writeHead(206, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('#EXTM3U\n#EXTINF:4,\nseg.ts\n')
    }
    else if (u.pathname === '/hang') { /* 挂起不响应：timeoutMs 穿透回归用例 */ }
    else { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}') }
  })
  await new Promise<void>(r => server.listen(0, () => r()))
  base = `http://127.0.0.1:${(server.address() as any).port}`
})

afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()))
})

const scheduler = new ProbeScheduler({ concurrency: 8, retries: 0 })
const opts = { depth: 3 as const, samples: 1, strictMobile: false, includeDisabled: false, timeoutMs: 10_000 }

describe('probeVideoSource', () => {
  it('t1 源 L3 全链 ok（复合串拆分 + 直链播放地址 206/mpegurl）', async () => {
    const obs = await probeVideoSource(
      { id: 't1x', name: 'T1', url: `${base}/api.php/provide/vod`, type: 't1', enabled: true },
      opts,
      scheduler,
    )
    expect(obs.status).toBe('ok')
    expect(obs.checks.categories?.count).toBe(1)
    expect(obs.checks.search?.selfHit).toBe(true)
    expect(obs.checks.search?.probeName).toBe('测试剧')
    expect(obs.checks.detail?.playUrlCount).toBe(1)
    expect(obs.checks.play?.ok).toBe(true)
    expect(obs.cleartext).toBe(true) // 127.0.0.1 http
    expect(obs.entity).toBe('source')
    expect(obs.domain).toBe('video')
  })

  it('t4-drpys → skipped local-gateway-required，零请求', async () => {
    const obs = await probeVideoSource(
      { id: 'd1', name: 'D', url: 'http://127.0.0.1:1/drpy', type: 't4-drpys', enabled: true },
      opts,
      scheduler,
    )
    expect(obs).toMatchObject({ status: 'skipped', reason: 'local-gateway-required' })
  })

  it('emby → skipped credentials-required（凭据存 App 本机 store，CLI 不可达）', async () => {
    const obs = await probeVideoSource(
      { id: 'e1', name: 'E', url: 'https://emby.example', type: 'emby', enabled: true, ext: { serverId: 's1' } },
      opts,
      scheduler,
    )
    expect(obs).toMatchObject({ status: 'skipped', reason: 'credentials-required' })
  })

  it('死源（500）→ fail', async () => {
    const obs = await probeVideoSource(
      { id: 'dead', name: 'Dead', url: `${base}/dead`, type: 't1', enabled: true },
      { ...opts, depth: 1 },
      scheduler,
    )
    expect(obs.status).toBe('fail')
  })

  it('includeDisabled 标记 disabled:true；samples>1 出 latencyMs', async () => {
    const site = { id: 't1d', name: 'T1D', url: `${base}/api.php/provide/vod`, type: 't1' as const, enabled: false }
    const obs = await probeVideoSource(site, { ...opts, depth: 1, includeDisabled: true, samples: 2 }, scheduler)
    expect(obs.disabled).toBe(true)
    expect(obs.latencyMs).toBeGreaterThanOrEqual(0)
  })

  it('strictMobile：cleartext 源 ok 降级 degraded', async () => {
    const obs = await probeVideoSource(
      { id: 't1s', name: 'T1S', url: `${base}/api.php/provide/vod`, type: 't1', enabled: true },
      { ...opts, depth: 1, strictMobile: true },
      scheduler,
    )
    expect(obs.status).toBe('degraded')
    expect(obs.reason).toBe('cleartext-blocked-on-mobile')
  })

  it('timeoutMs 穿透 L0：挂起端点在自定义短超时下 fail timeout（不再硬编码 10s）', async () => {
    const obs = await probeVideoSource(
      { id: 'hang', name: 'H', url: `${base}/hang`, type: 't1', enabled: true },
      { ...opts, depth: 0, timeoutMs: 300 },
      scheduler,
    )
    expect(obs.status).toBe('fail')
    expect(obs.reason).toBe('timeout')
  })
})
