// apps/desktop/electron/assistant-bridge-service.test.js
// 真 socket 测助手接口：Host 防线、配对门控、token 门控、四类片单下发。
import http from 'node:http'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  ASSISTANT_SERVICE_ID,
  clearAssistantToken,
  createAssistantBridgeService,
  getAssistantToken,
  setAssistantHandlers,
  setAssistantPairHandler,
} from './assistant-bridge-service.js'

let service
let base = ''

beforeAll(async () => {
  service = createAssistantBridgeService({ port: 0 })
  base = `http://127.0.0.1:${await service.start()}`
})
afterAll(() => service.stop())
beforeEach(() => {
  clearAssistantToken()
  setAssistantPairHandler(() => true)
  setAssistantHandlers({
    sources: async () => ({ video: [{ id: 'v1' }], live: [], novel: [], comic: [] }),
    search: async (domain, keyword) => ({ domain, keyword, titles: [{ handle: 't1', name: keyword }] }),
    open: async () => ({ ok: true }),
    share: async () => ({ url: 'http://lan.example/share' }),
    history: async () => [{ id: 'h1' }],
  })
})

describe('assistant bridge', () => {
  it('/health 免 token 且如实报配对状态', async () => {
    const body = await (await fetch(`${base}/health`)).json()
    expect(body.ok).toBe(true)
    expect(body.service).toBe(ASSISTANT_SERVICE_ID)
    expect(body.shell).toBe('electron')
    expect(body.paired).toBe(false)
  })

  it('非本机 Host 直接 403（DNS rebinding 防线）', async () => {
    const res = await new Promise((resolve, reject) => {
      const req = http.request(`${base}/health`, { headers: { host: 'evil.example.com' } }, resolve)
      req.on('error', reject)
      req.end()
    })
    expect(res.statusCode).toBe(403)
  })

  it('未配对时所有业务路由 401，text/plain 配对请求 415', async () => {
    expect((await fetch(`${base}/sources`)).status).toBe(401)
    const plain = await fetch(`${base}/pair/request`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })
    expect(plain.status).toBe(415)
  })

  it('用户拒绝配对 → 403；同意 → 下发 token 并放行业务路由', async () => {
    setAssistantPairHandler(() => false)
    const rejected = await fetch(`${base}/pair/request`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(rejected.status).toBe(403)
    expect(getAssistantToken()).toBeNull()

    setAssistantPairHandler(() => true)
    const ok = await fetch(`${base}/pair/request`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(ok.status).toBe(200)
    const { token } = await ok.json()
    expect(token).toBeTruthy()
    expect(token).toBe(getAssistantToken())
    const sources = await fetch(`${base}/sources`, { headers: { 'x-zplayer-assistant-token': token } })
    expect(sources.status).toBe(200)
    expect((await sources.json()).sources.video).toEqual([{ id: 'v1' }])
  })

  it('错误 token 401；撤销后原 token 立即失效', async () => {
    const paired = await fetch(`${base}/pair/request`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    const { token } = await paired.json()
    expect((await fetch(`${base}/sources`, { headers: { 'x-zplayer-assistant-token': 'bad' } })).status).toBe(401)
    clearAssistantToken()
    expect((await fetch(`${base}/sources`, { headers: { 'x-zplayer-assistant-token': token } })).status).toBe(401)
  })

  it('search / open / share / history 走注入的渲染层能力', async () => {
    const paired = await fetch(`${base}/pair/request`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    const { token } = await paired.json()
    const headers = { 'x-zplayer-assistant-token': token, 'content-type': 'application/json' }
    const search = await (await fetch(`${base}/search`, { method: 'POST', headers, body: JSON.stringify({ domain: 'video', keyword: '庆余年' }) })).json()
    expect(search.result).toEqual({ domain: 'video', keyword: '庆余年', titles: [{ handle: 't1', name: '庆余年' }] })
    expect((await (await fetch(`${base}/open`, { method: 'POST', headers, body: '{}' })).json()).ok).toBe(true)
    expect((await (await fetch(`${base}/share`, { method: 'POST', headers, body: '{}' })).json()).url).toBe('http://lan.example/share')
    expect((await (await fetch(`${base}/history`, { headers })).json()).history).toEqual([{ id: 'h1' }])
  })
})
