// SW resolve-play 消息路径测试：episodeNumber 集号对齐（手动换源保持集数）。
// 从真实 chrome.runtime.onMessage listener 入口打（不为测试改生产代码）。
// 锁三条语义：episodeNumber 对齐集号下标 / 不传回退第 1 集 / episodeIndex 优先于 episodeNumber。
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Site } from '@zplayer/shared/video'

vi.mock('@zplayer/shared/video', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zplayer/shared/video')>()
  return {
    ...actual,
    createAdapter: vi.fn(),
  }
})

import { createAdapter } from '@zplayer/shared/video'

const mockedCreateAdapter = vi.mocked(createAdapter)

const state = { sites: [] as Site[], desktopSites: [] as Site[] }
let listener: ((msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown) | undefined

function invokeResolvePlay(msg: Record<string, unknown>, onResponse?: (r: any) => void) {
  if (!listener) throw new Error('listener 未注册')
  return listener({ type: 'resolve-play', ...msg }, {}, (r) => onResponse?.(r))
}

const site = (id: string): Site => ({
  id,
  name: id,
  url: `https://${id}.example.com/api`,
  type: 't1',
  enabled: true,
})

/** 两集直链 m3u8（DIRECT 命中，不走 getPlayUrl / 播放页抓流） */
const DETAIL_TWO_EPS = {
  name: '测试连续剧',
  playFlags: ['ffzy'],
  playUrls: [['第1集$https://cdn.example.com/s1/index.m3u8', '第2集$https://cdn.example.com/s2/index.m3u8']],
}

describe('background resolve-play（onMessage 路径）', () => {
  beforeAll(async () => {
    ;(globalThis as any).chrome = {
      runtime: {
        onMessage: { addListener: (fn: typeof listener) => { listener = fn } },
        onConnect: { addListener: () => {} },
      },
      contextMenus: { removeAll: (cb?: () => void) => cb?.(), create: () => {}, onClicked: { addListener: () => {} } },
      action: { openPopup: async () => {} },
      tabs: { sendMessage: async () => {} },
      storage: {
        local: {
          // loadSites 现按数组 key 一次读两层（本地/桌面），桩要按数组语义逐 key 应答
          get: async (keys: string | string[]) => {
            const arr = Array.isArray(keys) ? keys : [keys]
            const out: Record<string, unknown> = {}
            for (const k of arr) {
              if (k === 'zplayer:sites') out[k] = state.sites
              else if (k === 'zplayer:desktop-sites') out[k] = state.desktopSites
            }
            return out
          },
        },
      },
    }
    await import('../background/index')
    if (!listener) throw new Error('background 模块未注册 onMessage listener')
  })

  beforeEach(() => {
    vi.resetAllMocks()
    state.sites = []
  })

  it('episodeNumber 集号对齐：手动换源带第 2 集 → currentIndex=1 且播 s2', async () => {
    state.sites = [site('good')]
    mockedCreateAdapter.mockImplementation((() => ({
      capabilities: { detail: true },
      getVideoDetail: async () => DETAIL_TWO_EPS,
    })) as any)

    let reply: any
    invokeResolvePlay({ siteId: 'good', videoId: 'v1', episodeNumber: 2 }, (r) => {
      reply = r
    })
    await vi.waitFor(() => expect(reply).toBeDefined())

    expect(reply.ok).toBe(true)
    expect(reply.kind).toBe('resolve-play')
    expect(reply.currentIndex).toBe(1)
    expect(reply.url).toBe('https://cdn.example.com/s2/index.m3u8')
  })

  it('不传 episodeNumber 维持现状：回退第 1 集（下标 0）', async () => {
    state.sites = [site('good')]
    mockedCreateAdapter.mockImplementation((() => ({
      capabilities: { detail: true },
      getVideoDetail: async () => DETAIL_TWO_EPS,
    })) as any)

    let reply: any
    invokeResolvePlay({ siteId: 'good', videoId: 'v1' }, (r) => {
      reply = r
    })
    await vi.waitFor(() => expect(reply).toBeDefined())

    expect(reply.ok).toBe(true)
    expect(reply.currentIndex).toBe(0)
    expect(reply.url).toBe('https://cdn.example.com/s1/index.m3u8')
  })

  it('episodeIndex 显式下标优先于 episodeNumber 集号', async () => {
    state.sites = [site('good')]
    mockedCreateAdapter.mockImplementation((() => ({
      capabilities: { detail: true },
      getVideoDetail: async () => DETAIL_TWO_EPS,
    })) as any)

    let reply: any
    invokeResolvePlay({ siteId: 'good', videoId: 'v1', episodeIndex: 1, episodeNumber: 1 }, (r) => {
      reply = r
    })
    await vi.waitFor(() => expect(reply).toBeDefined())

    expect(reply.ok).toBe(true)
    expect(reply.currentIndex).toBe(1)
  })
})
