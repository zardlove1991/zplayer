// apps/desktop/electron/extension-bridge-service.test.js
// 插件源同步桥：推送缓存形状校验（纯函数）+ 真服务路由往返（临时拉起真端口窗口，
// 真 HTTP 请求断言 /health 标识、/api/sites 快照、Host 防线、无 CORS 头、405/404）。
// 服务零 electron 依赖（只 node:http/net），无需 mock 直接 import。

import { describe, it, expect, afterAll } from 'vitest'
import http from 'node:http'
import {
  ensureExtBridgeService,
  stopExtBridgeService,
  setExtBridgeSites,
  setExtBridgeSitesProvider,
  setExtBridgePlayHandler,
  setExtBridgeCollectionHandler,
  getExtBridgeStatus,
} from './extension-bridge-service.js'

describe('setExtBridgeSites（推送缓存形状校验）', () => {
  it('非数组 payload 拒绝', () => {
    expect(setExtBridgeSites(undefined).ok).toBe(false)
    expect(setExtBridgeSites({ sites: [] }).ok).toBe(false)
  })

  it('id 非字符串条目被剔除，合法条目字段规范化', () => {
    const r = setExtBridgeSites([
      { id: 'a', name: '源A', url: 'https://a.example/api.php', type: 't1', enabled: true },
      { id: 123, name: '坏条目' },
      null,
      { id: 'b', name: '源B', url: 'https://b.example', type: 't0' }, // enabled 缺省 → true
      { id: 'c', name: '源C', url: 'https://c.example', type: 't4-drpys', ext: { extend: 'x.js' } },
      { id: 'd', name: '源D', url: 'https://d.example', type: 't0', ext: ['数组要丢'] },
    ])
    expect(r).toEqual({ ok: true, count: 4 })
    const status = getExtBridgeStatus()
    expect(status.sites).toBe(4)
  })
})

describe('真服务路由（ensure 拉起 + 真 HTTP 往返）', () => {
  let base = ''
  let started = false

  it('ensure 返回 ok+url；重复/并发 ensure 幂等同地址', async () => {
    const [a, b] = await Promise.all([ensureExtBridgeService(), ensureExtBridgeService()])
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(true)
    expect(a.url).toBe(b.url)
    const again = await ensureExtBridgeService()
    expect(again.url).toBe(a.url)
    base = a.url
    started = true
  })

  it('/health 带 service 标识与缓存源数（插件探测认别面）', async () => {
    const res = await fetch(`${base}/health`)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.service).toBe('zplayer-ext-bridge')
    expect(body.shell).toBe('electron')
    expect(body.sites).toBe(4)
    // 刻意无 CORS 头：普通网页跨源读不到（插件 SW 是 host_permissions 豁免的唯一消费方）
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('/api/sites 吐推送缓存快照', async () => {
    const res = await fetch(`${base}/api/sites`)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.sites.map(s => s.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(body.sites[2].ext).toEqual({ extend: 'x.js' })
    expect(body.sites[3].ext).toBeUndefined()
    // 推送更新后快照跟随（整层替换语义）
    setExtBridgeSites([{ id: 'x', name: '新', url: 'https://x.example', type: 't1', enabled: true }])
    const res2 = await fetch(`${base}/api/sites`)
    expect((await res2.json()).sites.map(s => s.id)).toEqual(['x'])
  })

  it('伪造 Host（DNS rebinding 形态）→ 403', async () => {
    const code = await new Promise((resolve) => {
      const url = new URL(`${base}/health`)
      const req = http.request({ host: url.hostname, port: url.port, path: '/health', headers: { host: 'evil.example.com' } }, (r) => {
        r.resume()
        r.on('end', () => resolve(r.statusCode))
      })
      req.on('error', () => resolve(0))
      req.end()
    })
    expect(code).toBe(403)
  })

  it('非 GET → 405；未知路径 → 404', async () => {
    const post = await fetch(`${base}/api/sites`, { method: 'POST' })
    expect(post.status).toBe(405)
    const notFound = await fetch(`${base}/nope`)
    expect(notFound.status).toBe(404)
  })

  it('POST /api/play：校验 url + 分发到 playHandler', async () => {
    const received = []
    setExtBridgePlayHandler(async (url, name) => {
      received.push({ url, name })
      return { ok: true }
    })
    const ok = await fetch(`${base}/api/play`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://cdn.example.com/s1.m3u8', name: '测试剧' }),
    })
    expect(ok.status).toBe(200)
    expect((await ok.json()).ok).toBe(true)
    expect(received).toEqual([{ url: 'https://cdn.example.com/s1.m3u8', name: '测试剧' }])

    // 非 http(s) url 拒绝（与 handleDeepLink 同口径，防 file:/javascript: 被播放器拉起）
    const bad = await fetch(`${base}/api/play`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'file:///etc/passwd' }),
    })
    expect(bad.status).toBe(400)
    expect(received).toHaveLength(1)

    // handler 报错 → 502 如实回传
    setExtBridgePlayHandler(async () => { throw new Error('主窗口未就绪') })
    const err = await fetch(`${base}/api/play`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://x.example.com/a.m3u8' }),
    })
    expect(err.status).toBe(502)
    expect((await err.json()).error).toContain('主窗口未就绪')
    setExtBridgePlayHandler(null)
  })

  it('POST /api/collection：白名单清洗 + 分发到 collectionHandler', async () => {    const received = []
    setExtBridgeCollectionHandler(async (payload) => {
      received.push(payload)
      return { ok: true }
    })
    const res = await fetch(`${base}/api/collection`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        history: [{
          id: 'v1', name: '测试连续剧', pic: 'javascript:alert(1)', siteId: 's1', playFlag: '直链',
          episodeIndex: 1, episodeName: '第2集', playUrls: ['https://cdn.example.com/b.m3u8', 'file:///evil'],
          progress: 300, duration: 1800, updatedAt: 123, evilField: 'drop',
          episodeProgressMap: { 1: { progress: 300, duration: 1800 }, bad: 'x' },
        }],
        favorites: [{ action: 'add', item: { id: 'v2', siteId: 's1', name: '剧2', addedAt: 5 } }],
        evil: 'drop',
      }),
    })
    expect(res.status).toBe(200)
    const sent = received[0]
    expect(sent.history).toHaveLength(1)
    expect(sent.history[0]).not.toHaveProperty('evilField')
    expect(sent.history[0].pic).toBeUndefined() // 非 http(s) pic 被剥
    expect(sent.history[0].playUrls).toEqual(['https://cdn.example.com/b.m3u8']) // file:// 被滤
    expect(Object.keys(sent.history[0].episodeProgressMap)).toEqual(['1'])
    expect(sent.favorites[0].action).toBe('add')
    expect(sent.evil).toBeUndefined()

    // 全部清洗后为空（history 缺 id + favorites 空）→ 400
    const empty = await fetch(`${base}/api/collection`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ history: [{ siteId: 's1' }], favorites: [] }),
    })
    expect(empty.status).toBe(400)
    setExtBridgeCollectionHandler(null)
  })

  it('POST /api/play 与 /api/collection：text/plain 简单请求 415，分发器零调用', async () => {
    const playCalls = []
    const collectionCalls = []
    setExtBridgePlayHandler(async (...args) => { playCalls.push(args); return { ok: true } })
    setExtBridgeCollectionHandler(async (...args) => { collectionCalls.push(args); return { ok: true } })
    try {
      // 恶意网页用 text/plain POST（不触发预检），body 仍是合法 JSON——旧实现会 JSON.parse 并触发副作用
      const play = await fetch(`${base}/api/play`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify({ url: 'https://cdn.example.com/evil.m3u8' }),
      })
      expect(play.status).toBe(415)
      const collection = await fetch(`${base}/api/collection`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify({ favorites: [{ action: 'add', item: { id: 'x', siteId: 's', name: 'x', addedAt: 1 } }] }),
      })
      expect(collection.status).toBe(415)
      expect(playCalls).toHaveLength(0)
      expect(collectionCalls).toHaveLength(0)
    }
    finally {
      setExtBridgePlayHandler(null)
      setExtBridgeCollectionHandler(null)
    }
  })

  it('GET /api/continue-watch：按需拉 provider，字段清洗只吐接力所需', async () => {
    setExtBridgeSitesProvider(() => ({
      executeJavaScript: async () => JSON.stringify([
        {
          id: 'v1', name: '测试连续剧', pic: 'javascript:evil', siteId: 's1', playFlag: 'ffzy',
          episodeIndex: 2, episodeName: '第3集', progress: 300, duration: 1800, updatedAt: 123,
          playUrls: ['第3集$https://cdn.example.com/c.m3u8', 'file:///evil'],
        },
        { nope: true }, // 缺 id/siteId → 滤除
      ]),
    }))
    try {
      const res = await fetch(`${base}/api/continue-watch`)
      const body = await res.json()
      expect(body.ok).toBe(true)
      expect(body.items).toHaveLength(1)
      const item = body.items[0]
      expect(item.pic).toBeUndefined() // 非 http(s) pic 剥除
      expect(item.playUrls).toEqual(['第3集$https://cdn.example.com/c.m3u8'])
      expect(item.episodeIndex).toBe(2)
    }
    finally {
      setExtBridgeSitesProvider(null)
    }
  })

  it('按需拉取器（双保险）：provider 现场拉的新鲜数据优先于推送缓存', async () => {
    // 推缓存是旧数据（1 条），provider 拉到 2 条 → /api/sites 回 2 条且缓存刷新
    setExtBridgeSites([{ id: 'stale', name: '旧', url: 'https://stale.example.com', type: 't1', enabled: true }])
    setExtBridgeSitesProvider(() => ({
      executeJavaScript: async () => JSON.stringify([
        { id: 'fresh1', name: '新1', url: 'https://f1.example.com', type: 't1', enabled: true },
        { id: 'fresh2', name: '新2', url: 'https://f2.example.com', type: 't0' },
      ]),
    }))
    try {
      const res = await fetch(`${base}/api/sites`)
      const body = await res.json()
      expect(body.sites.map(s => s.id)).toEqual(['fresh1', 'fresh2'])
      expect(getExtBridgeStatus().sites).toBe(2) // 缓存已随拉取刷新
    }
    finally {
      setExtBridgeSitesProvider(null) // 还原：后续用例不受影响
    }
  })

  it('provider 拉/失败/窗口未就绪 → 回退推送缓存', async () => {    setExtBridgeSites([{ id: 'cached', name: '缓存', url: 'https://c.example.com', type: 't1', enabled: true }])
    // provider 抛错
    setExtBridgeSitesProvider(() => { throw new Error('window gone') })
    let body = await (await fetch(`${base}/api/sites`)).json()
    expect(body.sites.map(s => s.id)).toEqual(['cached'])
    // provider 返回无 webContents（窗口未就绪）
    setExtBridgeSitesProvider(() => null)
    body = await (await fetch(`${base}/api/sites`)).json()
    expect(body.sites.map(s => s.id)).toEqual(['cached'])
    // executeJavaScript 返回非 JSON 字符串（页面异常）
    setExtBridgeSitesProvider(() => ({ executeJavaScript: async () => 'not-json{{{', }))
    body = await (await fetch(`${base}/api/sites`)).json()
    expect(body.sites.map(s => s.id)).toEqual(['cached'])
    setExtBridgeSitesProvider(null)
  })

  afterAll(async () => {
    if (started) stopExtBridgeService()
    const status = getExtBridgeStatus()
    expect(status.running).toBe(false)
  })
})
