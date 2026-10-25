// @vitest-environment happy-dom
// overlay 空态可行动面测试：候选 0 时渲染「⟳ 同步桌面源 / 源管理」两按钮；
// 首轮搜索完成前不显示按钮（区分「正在找」与「找完了没有」）；同步成功后
// 原地重跑接管（重连 Port）而绝不触发 destroy/onDestroyed（F5 保证）；
// 同步失败如实显示、不重跑。hls.js / dplayer mock 掉（不触发播放路径）。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Recognition } from '../recognition'

vi.mock('hls.js', () => ({
  default: class MockHls {
    static isSupported() { return true }
    static Events = { MANIFEST_PARSED: 'manifest-parsed', ERROR: 'error' }
    destroy() {}
    loadSource() {}
    attachMedia() {}
    on() {}
  },
}))
vi.mock('dplayer', () => ({
  default: class MockDPlayer {
    video = document.createElement('video')
    destroy() {}
  },
}))

import { mountTakeoverOverlay } from '../content/overlay'
import type { BackgroundResponse } from '../shared/messages'

const REC: Recognition = { title: '测试剧', season: 1, episode: 2, confidence: 'high' }

interface PortStub {
  name: string
  onMessage: { addListener: (fn: (msg: unknown) => void) => void }
  onDisconnect: { addListener: (fn: () => void) => void }
  postMessage: (m: unknown) => void
  disconnect: () => void
  fire: (m: unknown) => void
  posted: unknown[]
}

let ports: PortStub[] = []
let sentMessages: unknown[] = []
let syncReply: BackgroundResponse | null = null

function makePort(): PortStub {
  const listeners: ((msg: unknown) => void)[] = []
  const p: PortStub = {
    name: 'takeover',
    onMessage: { addListener: fn => listeners.push(fn) },
    onDisconnect: { addListener: () => {} },
    postMessage: (m: unknown) => { p.posted.push(m) },
    disconnect: () => {},
    fire: (m: unknown) => listeners.forEach(l => l(m)),
    posted: [],
  }
  return p
}

function stubChrome() {
  ports = []
  sentMessages = []
  ;(globalThis as any).chrome = {
    runtime: {
      connect: () => {
        const p = makePort()
        ports.push(p)
        return p
      },
      sendMessage: (msg: unknown) => {
        sentMessages.push(msg)
        return Promise.resolve(syncReply)
      },
    },
    storage: { local: { get: async () => ({}) } },
  }
}

function shadow(): ShadowRoot {
  const host = document.getElementById('zplayer-ext-overlay-host')
  if (!host?.shadowRoot) throw new Error('overlay host 未挂载')
  return host.shadowRoot
}

describe('overlay 空态可行动面（候选 0）', () => {
  beforeEach(() => {
    stubChrome()
    syncReply = null
    document.getElementById('zplayer-ext-overlay-host')?.remove()
  })

  it('首轮进行中显示「自动寻找中…」；candidates 空后渲染两按钮', () => {
    const onDestroyed = vi.fn()
    mountTakeoverOverlay(REC, { onDestroyed })
    expect(ports).toHaveLength(1)

    // 首轮未完成：空态是进度文案，不是按钮
    expect(shadow().querySelectorAll('.zp-action-btn')).toHaveLength(0)
    expect(shadow().querySelector('.zp-empty')?.textContent).toContain('自动寻找中')

    // 搜索落空（candidates []）：按钮出现
    ports[0].fire({ type: 'candidates', candidates: [] })
    const btns = shadow().querySelectorAll('.zp-action-btn')
    expect(btns).toHaveLength(2)
    expect(btns[0].textContent).toContain('同步桌面源')
    expect(btns[1].textContent).toContain('源管理')
  })

  it('同步按钮发 sync-desktop-sites；成功后重连 Port 重跑、绝不触发 onDestroyed', async () => {
    const onDestroyed = vi.fn()
    mountTakeoverOverlay(REC, { onDestroyed })
    ports[0].fire({ type: 'candidates', candidates: [] })
    ports[0].fire({ type: 'done', ok: false, error: '源里没有这部内容', candidates: [] })

    syncReply = { ok: true, kind: 'sync-desktop-sites', count: 5, skipped: [], syncedAt: Date.now() }
    ;(shadow().querySelectorAll('.zp-action-btn')[0] as HTMLElement).click()

    await vi.waitFor(() => expect(ports).toHaveLength(2)) // 重连新口重跑
    expect(sentMessages).toContainEqual({ type: 'sync-desktop-sites' })
    expect(ports[1].posted).toContainEqual({ keyword: REC.title, episode: REC.episode }) // 初始请求重发
    expect(onDestroyed).not.toHaveBeenCalled() // F5：不走 destroy 链
    expect(document.getElementById('zplayer-ext-overlay-host')).not.toBeNull() // overlay 仍在
    // 重跑后回到「自动寻找中」（新口未回消息，按钮让位）
    expect(shadow().querySelectorAll('.zp-action-btn')).toHaveLength(0)
  })

  it('同步失败如实显示、不重跑（仍是 1 个 Port）', async () => {
    mountTakeoverOverlay(REC)
    ports[0].fire({ type: 'candidates', candidates: [] })

    syncReply = { ok: false, error: '未接通桌面端（桌面端未运行，或被 Chrome 138+ 本机访问限制拦截）' }
    ;(shadow().querySelectorAll('.zp-action-btn')[0] as HTMLElement).click()

    await vi.waitFor(() => {
      const status = shadow().querySelector('.zp-status')?.textContent || ''
      expect(status).toContain('未接通桌面端')
    })
    expect(ports).toHaveLength(1) // 没有重跑
    expect(shadow().querySelectorAll('.zp-action-btn')).toHaveLength(2) // 按钮还在（可重试）
  })

  it('同步成功但 count=0（桌面无可用源）不盲目重跑，如实提示', async () => {
    mountTakeoverOverlay(REC)
    ports[0].fire({ type: 'candidates', candidates: [] })

    syncReply = { ok: true, kind: 'sync-desktop-sites', count: 0, skipped: [{ name: '我的Emby', reason: 'Emby 凭据只在桌面端' }], syncedAt: Date.now() }
    ;(shadow().querySelectorAll('.zp-action-btn')[0] as HTMLElement).click()

    await vi.waitFor(() => {
      const status = shadow().querySelector('.zp-status')?.textContent || ''
      expect(status).toContain('没有可同步的源')
    })
    expect(ports).toHaveLength(1)
  })
})
