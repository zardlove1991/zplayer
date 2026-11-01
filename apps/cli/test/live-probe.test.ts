import { createServer, type Server } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installNodePlatformHttp } from '../src/platform/node-fetch-client'
import { probeLiveSource } from '../src/probe/live'
import { ProbeScheduler } from '../src/probe/scheduler'

installNodePlatformHttp()

let server: Server
let base = ''

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    if (u.pathname === '/good.m3u8') {
      res.writeHead(206, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('#EXTM3U\n#EXTINF:4,\nseg.ts\n')
    }
    else if (u.pathname === '/list.m3u') {
      const text = readFileSync(join(__dirname, 'fixtures', 'providers.m3u'), 'utf8')
        .replace(/<ALIVE1>/g, `${base}/good.m3u8`)
        .replace(/<DEAD1>/g, `${base}/gone.m3u8`)
      res.writeHead(200, { 'content-type': 'audio/x-mpegurl' })
      res.end(text)
    }
    else if (u.pathname === '/empty.m3u') { res.writeHead(200); res.end('#EXTM3U\n') }
    else if (u.pathname === '/garbage') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>not a playlist</html>') }
    else if (u.pathname === '/hard.m3u') {
      res.writeHead(200, { 'content-type': 'audio/x-mpegurl' })
      res.end([
        '#EXTM3U',
        '#EXTINF:-1 g,Fake-M3u8',
        `${base}/fake.m3u8`,
        '#EXTINF:-1 g,Bom-M3u8',
        `${base}/bom.m3u8`,
        '#EXTINF:-1 g,Redirect-Placeholder',
        `${base}/redir-error`,
        '',
      ].join('\n'))
    }
    else if (u.pathname === '/fake.m3u8') {
      // 200 + mpegurl 头但正文是 HTML 错误页：只看头会假 ok，#EXTM3U 前缀嗅探兜住
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('<html>token expired</html>')
    }
    else if (u.pathname === '/bom.m3u8') {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('\uFEFF#EXTM3U\n#EXTINF:4,\nseg.ts\n')
    }
    else if (u.pathname === '/redir-error') {
      res.writeHead(302, { location: `${base}/error_1.mp4` })
      res.end()
    }
    else if (u.pathname === '/error_1.mp4') {
      res.writeHead(200, { 'content-type': 'video/mp4' })
      res.end('xx')
    }
    else if (u.pathname === '/slow.m3u') {
      res.writeHead(200, { 'content-type': 'audio/x-mpegurl' })
      res.end(['#EXTM3U', '#EXTINF:-1 g,Dribble', `${base}/dribble.m3u8`, '#EXTINF:-1 g,Reset-After-Head', `${base}/reset-after-head.m3u8`, ''].join('\n'))
    }
    else if (u.pathname === '/dribble.m3u8') {
      // 慢滴：逐字节 flush，模拟动态生成清单的分块输出（httpProbe 单块 read 会不足 #EXTM3U 前缀）
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
      const body = '#EXTM3U\n#EXTINF:4,\nseg.ts\n'
      let i = 0
      const timer = setInterval(() => {
        if (i >= body.length) {
          clearInterval(timer)
          res.end()
          return
        }
        res.write(body[i++])
      }, 3)
      res.on('close', () => clearInterval(timer))
    }
    else if (u.pathname === '/reset-after-head.m3u8') {
      // 头到手后掐断：firstChunk undefined → 跳过嗅探仅凭头判定（不伪装成 not-m3u8-body）
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.flushHeaders()
      setTimeout(() => res.destroy(), 10)
    }
    else if (u.pathname === '/hang') { /* 挂起不响应：timeoutMs 穿透回归用例 */ }
    else { res.writeHead(404); res.end() }
  })
  await new Promise<void>(r => server.listen(0, () => r()))
  base = `http://127.0.0.1:${(server.address() as any).port}`
})

afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()))
})

const scheduler = new ProbeScheduler({ concurrency: 8, retries: 0 })
const opts = { channelSample: null, timeoutMs: 8000 }

describe('probeLiveSource', () => {
  it('m3u 解析 + 频道探活 + 源级聚合（2/3 ok → degraded）', async () => {
    const obs = await probeLiveSource(
      { id: 'l1', name: 'L1', url: `${base}/list.m3u`, type: 'remote', enabled: true },
      opts,
      scheduler,
    )
    expect(obs.channelStats.total).toBe(3)
    expect(obs.channelStats.ok).toBe(2)
    expect(obs.status).toBe('degraded') // 2/3 = 66.7%
    expect(obs.channels.filter(c => c.status === 'ok')).toHaveLength(2)
    expect(obs.entity).toBe('source')
    // 多线路兜底：Multi-Route 第 1 条死、第 2 条活 → ok
    const multi = obs.channels.find(c => c.channelName === 'Multi-Route')
    expect(multi?.status).toBe('ok')
    expect(multi?.routeIndex).toBe(1)
  })

  it('0 频道 = fail no-channels（空表头与垃圾 HTML 同走此径，spec §7.3）', async () => {
    expect((await probeLiveSource({ id: 'l2', name: 'E', url: `${base}/empty.m3u`, type: 'remote', enabled: true }, opts, scheduler)).reason).toBe('no-channels')
    expect((await probeLiveSource({ id: 'l3', name: 'G', url: `${base}/garbage`, type: 'remote', enabled: true }, opts, scheduler)).reason).toBe('no-channels')
  })

  it('channelSample stride 抽样（3 频道取 1 → 只探第 1 个）', async () => {
    const obs = await probeLiveSource(
      { id: 'l4', name: 'L4', url: `${base}/list.m3u`, type: 'remote', enabled: true },
      { ...opts, channelSample: 1 },
      scheduler,
    )
    expect(obs.channels).toHaveLength(1)
    expect(obs.channels[0].channelName).toBe('Alive-1')
    // 源级聚合分母是 probed（1），不是 total（3）——修复前 1/3 被误判 degraded
    expect(obs.status).toBe('ok')
    expect(obs.channelStats).toEqual({ total: 3, ok: 1, fail: 0 })
  })

  it('频道级观测带 parentSourceId 与 cleartext', async () => {
    const obs = await probeLiveSource(
      { id: 'l5', name: 'L5', url: `${base}/list.m3u`, type: 'remote', enabled: true },
      opts,
      scheduler,
    )
    const ok1 = obs.channels.find(c => c.channelName === 'Alive-1')!
    expect(ok1.parentSourceId).toBe('l5')
    expect(ok1.entity).toBe('channel')
    expect(ok1.cleartext).toBe(true)
  })

  it('timeoutMs 穿透清单拉取：挂起端点在自定义短超时下 fail（不再硬编码 10s）', async () => {
    const started = Date.now()
    const obs = await probeLiveSource(
      { id: 'l6', name: 'H', url: `${base}/hang`, type: 'remote', enabled: true },
      { channelSample: null, timeoutMs: 300 },
      scheduler,
    )
    expect(obs.status).toBe('fail')
    expect(obs.reason).toBe('parse-error')
    expect(Date.now() - started).toBeLessThan(2000) // 300ms 超时生效，10s 硬编码则必超此界
  })

  it('频道判定对齐批次 F：假 m3u8 嗅探 / BOM 容错 / 占位重定向拦截', async () => {
    const obs = await probeLiveSource(
      { id: 'l7', name: 'HARD', url: `${base}/hard.m3u`, type: 'remote', enabled: true },
      opts,
      scheduler,
    )
    const byName = Object.fromEntries(obs.channels.map(c => [c.channelName, c]))
    // 200 + mpegurl 头但正文 HTML → 嗅探拒（此前判 ok 的假阳性）
    expect(byName['Fake-M3u8']!.status).toBe('fail')
    expect(byName['Fake-M3u8']!.error).toContain('not-m3u8-body')
    // BOM 剥除后 #EXTM3U 前缀校验通过（stripBom 同一实现）
    expect(byName['Bom-M3u8']!.status).toBe('ok')
    // token 失效 302 → error_1.mp4（200 合法媒体）→ 占位重定向拦截
    expect(byName['Redirect-Placeholder']!.status).toBe('fail')
    expect(byName['Redirect-Placeholder']!.error).toContain('placeholder-redirect')
    expect(obs.status).toBe('degraded') // 1/3 ok
  })

  it('httpProbe 契约回归：慢滴分块累积后嗅探仍过；读体失败跳过嗅探仅凭头判定', async () => {
    const obs = await probeLiveSource(
      { id: 'l8', name: 'SLOW', url: `${base}/slow.m3u`, type: 'remote', enabled: true },
      opts,
      scheduler,
    )
    const byName = Object.fromEntries(obs.channels.map(c => [c.channelName, c]))
    // 单块 read 不足前缀的慢滴清单：累积读（≤16KB）后 #EXTM3U 前缀校验通过 → ok
    expect(byName['Dribble']!.status).toBe('ok')
    // 头 200 + mpegurl 但读体被掐（firstChunk undefined）：跳过嗅探按头判定 ok，不报 not-m3u8-body
    expect(byName['Reset-After-Head']!.status).toBe('ok')
    expect(obs.status).toBe('ok')
  })
})
