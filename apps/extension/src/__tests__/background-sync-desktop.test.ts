// 「一键同步桌面源」SW 消息路径测试：从真实 chrome.runtime.onMessage listener 打。
// 锁四条语义：端口窗口探测认 service 标识（不认别的服务）/ 桌面端不在 → 如实报错 /
// mapDesktopSitesPayload 过滤面（emby、桌面停用、非 http(s)、未知 type 跳过并给原因）/
// 整层替换写桌面层（zplayer:desktop-sites + syncedAt，绝不动本地层 zplayer:sites）。
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

let listener: ((msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown) | undefined
const storageSetCalls: { [key: string]: unknown }[] = []

const state = { sites: [] as unknown[], desktopSites: [] as unknown[] }

/** 按 URL 路由的 fetch 桩：healthReply / sitesReply 由用例注入；其余一律 reject（口没开） */
let healthReply: { status: number, body: unknown } | null = null
let sitesReply: { status: number, body: unknown } | null = null

vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
  const url = String(input)
  if (url.endsWith('/health')) {
    if (!healthReply) throw new TypeError('fetch failed')
    return {
      ok: healthReply.status >= 200 && healthReply.status < 300,
      status: healthReply.status,
      json: async () => healthReply!.body,
    }
  }
  if (url.endsWith('/api/sites')) {
    if (!sitesReply) throw new TypeError('fetch failed')
    return {
      ok: sitesReply.status >= 200 && sitesReply.status < 300,
      status: sitesReply.status,
      json: async () => sitesReply!.body,
    }
  }
  throw new TypeError('fetch failed')
}))

describe('background sync-desktop-sites（onMessage 路径）', () => {
  beforeAll(async () => {
    ;(globalThis as any).chrome = {
      runtime: {
        onMessage: { addListener: (fn: typeof listener) => { listener = fn } },
        onConnect: { addListener: () => {} },
        openOptionsPage: async () => {},
      },
        contextMenus: { removeAll: (cb?: () => void) => cb?.(), create: () => {}, onClicked: { addListener: () => {} } },
        action: { openPopup: async () => {} },
        tabs: { sendMessage: async () => {} },
      storage: {
        local: {
          get: async (keys: string | string[]) => {
            const arr = Array.isArray(keys) ? keys : [keys]
            const out: Record<string, unknown> = {}
            for (const k of arr) {
              if (k === 'zplayer:sites') out[k] = state.sites
              else if (k === 'zplayer:desktop-sites') out[k] = state.desktopSites
            }
            return out
          },
          set: async (obj: { [key: string]: unknown }) => {
            storageSetCalls.push(obj)
          },
        },
      },
    }
    await import('../background/index')
    if (!listener) throw new Error('background 模块未注册 onMessage listener')
  })

  beforeEach(() => {
    healthReply = null
    sitesReply = null
    storageSetCalls.length = 0
    state.sites = []
    state.desktopSites = []
  })

  it('命中桌面桥 → 过滤落库整层替换 + 本地层不被触碰', async () => {
    healthReply = { status: 200, body: { ok: true, service: 'zplayer-ext-bridge', sites: 5 } }
    sitesReply = {
      status: 200,
      body: {
        ok: true,
        sites: [
          { id: 'ok1', name: '量子', url: 'https://cj.example.com/vod', type: 't1', enabled: true },
          { id: 'ok2', name: 'drpy源', url: 'http://127.0.0.1:28910/gw/abc', type: 't4-drpys' }, // enabled 缺省=收
          { id: 'emb', name: '我的Emby', url: 'https://emb.example.com', type: 'emby', enabled: true },
          { id: 'off', name: '停用源', url: 'https://off.example.com/vod', type: 't1', enabled: false },
          { id: 'bad', name: '坏地址', url: 'ftp://x', type: 't1', enabled: true },
          { id: 'unk', name: '未知型', url: 'https://u.example.com', type: 't2', enabled: true },
        ],
      },
    }
    let reply: any
    listener!({ type: 'sync-desktop-sites' }, {}, (r) => { reply = r })
    await vi.waitFor(() => expect(reply).toBeDefined())

    expect(reply.ok).toBe(true)
    expect(reply.kind).toBe('sync-desktop-sites')
    expect(reply.count).toBe(2)
    const skippedText = JSON.stringify(reply.skipped)
    expect(skippedText).toContain('Emby 凭据只在桌面端')
    expect(skippedText).toContain('桌面端已停用')
    expect(skippedText).toContain('http(s)')
    expect(skippedText).toContain('未知源类型')

    // 整层替换写桌面层：只有一次 set，且不带 zplayer:sites（本地层绝不被同步触碰）
    expect(storageSetCalls).toHaveLength(1)
    const written = storageSetCalls[0]
    const desktopWritten = written['zplayer:desktop-sites'] as { id: string }[]
    expect(desktopWritten).toHaveLength(2)
    expect(desktopWritten[0].id).toBe('ok1')
    expect(typeof written['zplayer:desktop-synced-at']).toBe('number')
    expect(written['zplayer:sites']).toBeUndefined()
  })

  it('端口上跑的是别的服务（service 标识不符）→ 不认，如实报未接通', async () => {
    healthReply = { status: 200, body: { ok: true, service: 'someone-else' } }
    let reply: any
    listener!({ type: 'sync-desktop-sites' }, {}, (r) => { reply = r })
    await vi.waitFor(() => expect(reply).toBeDefined())
    expect(reply.ok).toBe(false)
    expect(reply.error).toContain('未接通桌面端')
    expect(storageSetCalls).toHaveLength(0)
  })

  it('桌面端未运行（全口拒绝）→ ok:false 如实报错（文案含剪贴板兜底引导）', async () => {
    let reply: any
    listener!({ type: 'sync-desktop-sites' }, {}, (r) => { reply = r })
    await vi.waitFor(() => expect(reply).toBeDefined())
    expect(reply.ok).toBe(false)
    expect(reply.error).toContain('未接通桌面端')
    expect(reply.error).toContain('复制源清单')
  })
})
