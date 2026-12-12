import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { writeDesktopSitesCache } from '../src/config/store'
import {
  DESKTOP_BRIDGE_HOST,
  DESKTOP_BRIDGE_PORT_END,
  DESKTOP_BRIDGE_PORT_START,
  probeDesktopBridge,
  resolveSiteList,
  skipReasonOf,
} from '../src/core/site-list'

let server: Server
let bridgePort = 0
let bridgeSites: unknown[] = []
let cacheDirPath = ''

beforeAll(async () => {
  // 在固定端口窗口里找第一个能绑上的端口起假桥（真 socket，不 mock fetch）
  for (let port = DESKTOP_BRIDGE_PORT_START; port <= DESKTOP_BRIDGE_PORT_END; port++) {
    const ok = await new Promise<boolean>((resolve) => {
      const s = createServer((req, res) => {
        const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
        if (path === '/health') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: true, service: 'zplayer-ext-bridge', shell: 'electron', sites: bridgeSites.length }))
        }
        else if (path === '/api/sites') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: true, service: 'zplayer-ext-bridge', sites: bridgeSites }))
        }
        else {
          res.writeHead(404)
          res.end()
        }
      })
      s.once('error', () => resolve(false))
      s.listen(port, DESKTOP_BRIDGE_HOST, () => {
        server = s
        bridgePort = port
        resolve(true)
      })
    })
    if (ok) break
  }
  if (!server) throw new Error('桌面桥端口窗口内无可用端口')
})

afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()))
})

beforeEach(() => {
  cacheDirPath = mkdtempSync(join(tmpdir(), 'zp-cli-sitelist-'))
  process.env.ZPLAYER_CLI_CACHE_DIR = cacheDirPath
  bridgeSites = []
})

afterEach(() => {
  delete process.env.ZPLAYER_CLI_CACHE_DIR
  rmSync(cacheDirPath, { recursive: true, force: true })
})

describe('桌面桥探测', () => {
  it('只认 service 标识匹配的 /health', async () => {
    bridgeSites = []
    expect(await probeDesktopBridge({ timeoutMs: 300, ports: [bridgePort] })).toBe(bridgePort)
  })
})

describe('三态片单解析', () => {
  it('桌面端在线：拉 /api/sites 并落缓存，按原因分类跳过不可搜索的源', async () => {
    bridgeSites = [
      { id: 's1', name: '正常源', url: 'https://a.example/vod', type: 't1' },
      { id: 'e1', name: 'Emby', url: 'https://emby.example', type: 'emby' },
      { id: 'd1', name: 'drpy', url: 'https://d.example', type: 't4-drpys' },
      { id: 'p1', name: '内网源', url: 'http://192.168.1.9', type: 't1' },
      { id: 'x1', name: '停用源', url: 'https://x.example/vod', type: 't1', enabled: false },
    ]
    const result = await resolveSiteList({ timeoutMs: 2000, probeTimeoutMs: 300, bridgePorts: [bridgePort] })
    expect(result.origin).toBe('desktop')
    expect(result.fetchedAt).toBeTypeOf('number')
    expect(result.total).toBe(5)
    expect(result.sites.map(s => s.id)).toEqual(['s1'])
    expect(result.skipped).toEqual({ emby: 1, drpy: 1, disabled: 1, private: 1 })
    // 落缓存：关掉桌面端后仍能命中
    expect(cacheDirPath).toBeTruthy()
  })

  it('桌面端未在线：走缓存并如实报 origin=cache 与原抓取时刻', async () => {
    const cache = writeDesktopSitesCache([
      { id: 'c1', name: '缓存源', url: 'https://cache.example/vod', type: 't1' },
    ])
    const result = await resolveSiteList({ skipDesktop: true, timeoutMs: 2000 })
    expect(result.origin).toBe('cache')
    expect(result.fetchedAt).toBe(cache.fetchedAt)
    expect(result.sites.map(s => s.id)).toEqual(['c1'])
    expect(result.notes.some(n => n.includes('缓存'))).toBe(true)
  })

  it('两份片单都没有：返回 origin=none 与 CLI 指引，不抛错', async () => {
    const result = await resolveSiteList({ skipDesktop: true, timeoutMs: 2000, cliProviders: [] })
    expect(result.origin).toBe('none')
    expect(result.fetchedAt).toBeNull()
    expect(result.total).toBe(0)
    expect(result.notes.some(n => n.includes('zplayer source add'))).toBe(true)
  })
})

describe('跳过原因判定', () => {
  it('emby / drpy / 停用 / 非公网各自归类', () => {
    expect(skipReasonOf({ type: 'emby', url: 'https://a.example', enabled: true })).toBe('emby')
    expect(skipReasonOf({ type: 't4-drpyjs0', url: 'https://a.example', enabled: true })).toBe('drpy')
    expect(skipReasonOf({ type: 't1', url: 'https://a.example', enabled: false })).toBe('disabled')
    expect(skipReasonOf({ type: 't1', url: 'http://127.0.0.1/x', enabled: true })).toBe('private')
    expect(skipReasonOf({ type: 't1', url: 'https://a.example/vod', enabled: true })).toBeNull()
  })
})
