// e2e：假 tvbox 订阅 + 假 CMS + 假 m3u → runCli(['probe', …]) → 退出码/JSON 契约/脱敏。
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installNodePlatformHttp } from '../src/platform/node-fetch-client'
import { runCli } from '../src/commands/probe'

installNodePlatformHttp()

let server: Server
let base = ''
let configDir: string
let cacheDir: string
const lines: string[] = []
const errLines: string[] = []
const io = {
  stdout: (s: string) => lines.push(s),
  stderr: (s: string) => errLines.push(s),
}

const T1_VIDEO = { vod_id: 9, vod_name: '测试剧', vod_remarks: '全12集' }

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    const json = (b: any) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(b))
    }
    if (u.pathname === '/tvbox.json') {
      json({
        sites: [
          { key: 'good', name: '好源', type: 1, api: `${base}/vod` },
          { key: 'dr1', name: 'drpy源', type: 3, api: 'https://raw.example/drpy2.min.js', ext: 'https://raw.example/x.js' },
        ],
        lives: [{ name: '直播', type: 0, url: `${base}/list.m3u` }],
      })
    }
    else if (u.pathname === '/vod' && u.searchParams.get('ac') === 'class') json({ class: [{ type_id: 1, type_name: '剧情' }] })
    else if (u.pathname === '/vod' && u.searchParams.get('ac') === 'detail') json({ list: [{ ...T1_VIDEO, vod_play_from: 'L1', vod_play_url: `第1集$${base}/1.m3u8` }] })
    else if (u.pathname === '/vod' && (u.searchParams.get('wd') !== null || u.searchParams.get('ac') === 'videolist')) json({ page: 1, pagecount: 1, total: 1, list: [T1_VIDEO] })
    else if (u.pathname === '/list.m3u') {
      res.writeHead(200)
      res.end(`#EXTM3U\n#EXTINF:-1 g,CCTV-1\n${base}/1.m3u8\n`)
    }
    else if (u.pathname === '/1.m3u8') {
      res.writeHead(206, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('#EXTM3U\n#EXTINF:4,\ns.ts\n')
    }
    else { res.writeHead(404); res.end() }
  })
  await new Promise<void>(r => server.listen(0, () => r()))
  base = `http://127.0.0.1:${(server.address() as any).port}`
  configDir = mkdtempSync(join(tmpdir(), 'zp-e2e-cfg-'))
  cacheDir = mkdtempSync(join(tmpdir(), 'zp-e2e-cache-'))
  process.env.ZPLAYER_CLI_CONFIG_DIR = configDir
  process.env.ZPLAYER_CLI_CACHE_DIR = cacheDir
  await runCli(['source', 'add', `${base}/tvbox.json`, '--name', 'e2e'], io)
})

afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()))
  delete process.env.ZPLAYER_CLI_CONFIG_DIR
  delete process.env.ZPLAYER_CLI_CACHE_DIR
  rmSync(configDir, { recursive: true, force: true })
  rmSync(cacheDir, { recursive: true, force: true })
})

describe('probe e2e（subscription provider + 双域引擎）', () => {
  it('--from subscription --json：退出码 0、summary 含 skipped、频道级 observations 带 parent', async () => {
    lines.length = 0
    errLines.length = 0
    const code = await runCli(['probe', '--from', 'subscription', '--json'], io)
    expect(code).toBe(0)
    const report = JSON.parse(lines.join(''))
    expect(report.schemaVersion).toBe(1)
    expect(report.summary.total).toBe(3) // 好源 + drpy（skipped）+ 直播源
    expect(report.summary.ok).toBe(2)
    expect(report.summary.skipped).toBe(1) // drpy 无网关 = skipped，不进 fail（退出码保持 0）
    const channelObs = report.observations.filter((o: any) => o.entity === 'channel')
    expect(channelObs.length).toBeGreaterThanOrEqual(1)
    expect(channelObs[0].parentSourceId).toBeTruthy()
    expect(report.options).toMatchObject({ depth: 2, strictMobile: false, redact: true })
  })

  it('--domain video 只出 video 源；JSON 无凭据泄漏（脱敏默认开）', async () => {
    lines.length = 0
    errLines.length = 0
    await runCli(['source', 'add', `${base}/missing.json?token=SECRET`, '--name', '带凭据'], io)
    const code = await runCli(['probe', '--from', 'subscription', '--domain', 'video', '--json'], io)
    expect(code).toBe(0)
    const out = lines.join('') + errLines.join('')
    expect(out).not.toContain('SECRET')
  })

  it('--from webdav 无配置 → 退出码 2', async () => {
    const code = await runCli(['probe', '--from', 'webdav', '--json'], io)
    expect(code).toBe(2)
  })

  it('--no-channels：options.channels=false、无频道 obs、live 源 reason=channels-skipped', async () => {
    lines.length = 0
    expect(await runCli(['probe', '--from', 'subscription', '--no-channels', '--json'], io)).toBe(0)
    const report = JSON.parse(lines.join(''))
    expect(report.options.channels).toBe(false) // commander v14 不认 '--x / --no-x' 联写，只能单独声明 --no-x
    expect(report.observations.some((o: any) => o.entity === 'channel')).toBe(false)
    const live = report.observations.find((o: any) => o.domain === 'live')
    expect(live.reason).toBe('channels-skipped')
    expect(live.channelStats.ok).toBeUndefined() // ok:0/N 会读成「全挂」
  })

  it('--from webdav 全 provider 失败 → 退出码 3', async () => {
    await runCli(['config', 'set', 'webdav.endpoint', `${base}/nowhere/`], io)
    const code = await runCli(['probe', '--from', 'webdav', '--json'], io)
    expect(code).toBe(3)
  })

  it('全 ok 或 skipped → 0；存在 fail → 1', async () => {
    lines.length = 0
    expect(await runCli(['probe', '--from', 'subscription', '--json'], io)).toBe(0)
    // 对一个必死源登记订阅：404 清单 → 源级 fail → 退出码 1（live 域）
    await runCli(['source', 'add', `${base}/dead-list.m3u`, '--name', '死清单', '--kind', 'm3u'], io)
    const code = await runCli(['probe', '--from', 'subscription', '--domain', 'live', '--json'], io)
    expect(code).toBe(1)
  })
})
